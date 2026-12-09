#!/usr/bin/env python3
"""Preview or atomically import and publish the curated Grade 8A Chinese decks."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys

from build_grade8a_chinese_cards import CURATED_DIR


# Keep the original node IDs so learners' disabled-node settings follow the lesson.
LEGACY_NODES = {
    **{
        f"nd_cn8a_l{lesson:02d}": f"nd_cn8a_{old}"
        for old, lesson in enumerate((1, 4, 5, 6, 7, 8, 9, 10), 1)
    },
    **{
        f"nd_poem8a_{order:02d}": f"nd_poem8a_{old}"
        for order, old in enumerate((1, 2, 3, 4, 8, 5, 6, 10, 7, 9), 1)
    },
}
EXPECTED = {"tb_pep_cn_8a_full": (18, 207), "tb_pep_poem_8a_full": (10, 71)}
BOOK_FIELDS = {
    "subjectId": "subject_id", "stage": "stage", "gradeLabel": "grade_label",
    "publisher": "publisher", "title": "title", "description": "description",
}


def render(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_decks():
    bundle = json.loads((CURATED_DIR / "cards.json").read_text(encoding="utf-8"))
    decks = bundle["decks"]
    require(bundle["schemaVersion"] == 1 and [d["textbookId"] for d in decks] == list(EXPECTED),
            "Unexpected card package version or textbook IDs")
    for deck in decks:
        book_id = deck["textbookId"]
        nodes, cards = deck["nodes"], deck["cards"]
        require((len(nodes), len(cards)) == EXPECTED[book_id], f"Unexpected counts for {book_id}")
        node_ids = [n["id"] for n in nodes]
        for entries, key in ((nodes, "id"), (cards, "id"), (cards, "itemId")):
            require(len({entry[key] for entry in entries}) == len(entries), f"Duplicate {key} in {book_id}")
        for entries in (nodes, cards):
            require([e["sortOrder"] for e in entries] == list(range(1, len(entries) + 1)),
                    f"Unexpected sort order in {book_id}")
        require(set(node_ids) == {c["nodeId"] for c in cards} and all(n["parentId"] is None for n in nodes),
                f"Invalid node references in {book_id}")
    return decks


def card_identity(node_id, template, key, prompt, answer):
    if template == "word":
        word = answer["hanzi"]
        if node_id == "nd_cn8a_2" and word == "屏息":
            word = "屏息敛声"
        return template, node_id, word
    if template == "poem":
        # Ignore display-title changes and line wrapping, but match the actual passage.
        text = re.sub(r"[^\w]+", "", "".join(prompt["lines"]))
        # The two editions place this short transition on opposite sides of the same break.
        if key == "得道多助，失道寡助（第1段）":
            text = text.removesuffix("故曰")
        elif key == "得道多助，失道寡助（第2段）":
            text = text.removeprefix("故曰")
        return template, node_id, text
    return template, node_id, key


def write_row(db, table, values, now):
    """Upsert a draft row without changing its owner or timestamps on a rerun."""
    previous = db.execute(f"SELECT * FROM {table} WHERE id=?", (values["id"],)).fetchone()
    if previous is None:
        inserted = {**values, "created_at": now, "updated_at": now}
        columns = ", ".join(inserted)
        placeholders = ", ".join("?" for _ in inserted)
        db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", tuple(inserted.values()))
        return
    for key in ("textbook_id", "item_id", "subject_id"):
        if key in values:
            require(previous[key] == values[key], f"ID ownership conflict in {table}: {values['id']}")
    changes = {key: value for key, value in values.items() if previous[key] != value}
    if changes:
        changes["updated_at"] = now
        assignments = ", ".join(f"{key}=?" for key in changes)
        db.execute(f"UPDATE {table} SET {assignments} WHERE id=?", (*changes.values(), values["id"]))


def import_deck(db, deck, now):
    book_id = deck["textbookId"]
    book = {"id": book_id, **{key: deck[key] for key in BOOK_FIELDS}}
    write_row(db, "learning_textbooks", {
        "id": book_id, **{column: book[key] for key, column in BOOK_FIELDS.items()},
    }, now)

    nodes = []
    stored_nodes = {}
    for source in deck["nodes"]:
        source_id = source["id"]
        node_id = LEGACY_NODES.get(source_id, source_id)
        stored_nodes[source_id] = node_id
        current_order = db.execute("SELECT sort_order FROM learning_nodes WHERE id=?", (node_id,)).fetchone()
        if current_order is not None and current_order["sort_order"] != source["sortOrder"]:
            print(f"  Move {source['title']}: {current_order['sort_order']} → {source['sortOrder']}")
        nodes.append({"id": node_id, "textbookId": book_id, "title": source["title"], "sortOrder": source["sortOrder"]})
        write_row(db, "learning_nodes", {
            "id": node_id, "textbook_id": book_id, "parent_id": None,
            "title": source["title"], "sort_order": source["sortOrder"],
        }, now)

    previous_cards = db.execute("""
        SELECT c.*, i.business_key, i.template_type, i.payload_json,
               i.node_id AS item_node_id, i.textbook_id AS item_book_id
        FROM learning_cards c JOIN learning_items i ON i.id=c.item_id
        WHERE c.textbook_id=? ORDER BY c.sort_order, c.id
    """, (book_id,)).fetchall()
    identities = {}
    source_ids = {}
    used_items = set()
    for row in previous_cards:
        require(row["item_book_id"] == book_id and row["item_node_id"] == row["node_id"],
                f"Inconsistent item/card ownership: {row['id']}")
        require(row["item_id"] not in used_items, f"Item has multiple existing cards: {row['item_id']}")
        used_items.add(row["item_id"])
        source_id = json.loads(row["payload_json"]).get("curatedCardId")
        if source_id is not None:
            require(source_id not in source_ids, f"Duplicate stored curated ID: {source_id}")
            source_ids[source_id] = row
        elif not row["archived"]:
            identity = card_identity(row["node_id"], row["template_type"], row["business_key"],
                                     json.loads(row["prompt_json"]), json.loads(row["answer_json"]))
            identities.setdefault(identity, []).append(row)

    used_cards = set()
    items, cards = [], []
    metadata = {node["id"]: node for node in deck["nodes"]}
    reused = 0
    for source in deck["cards"]:
        node_id = stored_nodes[source["nodeId"]]
        template = source["templateType"]
        key = source["businessKey"]
        prompt, answer = source["prompt"], source["answer"]
        identity = card_identity(node_id, template, key, prompt, answer)
        candidates = identities.get(identity, [])
        existing = source_ids.get(source["id"])
        if existing is None:
            require(len(candidates) <= 1, f"Ambiguous legacy mapping for {source['id']}")
            existing = next(iter(candidates), None)
        if existing is not None:
            require(existing["template_type"] == template, f"Card template changed for {source['id']}")
            card_id, item_id = existing["id"], existing["item_id"]
            payload = json.loads(existing["payload_json"])
            reused += 1
        else:
            card_id, item_id = source["id"], source["itemId"]
            for table, identifier in (("learning_cards", card_id), ("learning_items", item_id)):
                require(db.execute(f"SELECT 1 FROM {table} WHERE id=?", (identifier,)).fetchone() is None,
                        f"Unmatched existing ID in {table}: {identifier}")
            payload = {}
        require(card_id not in used_cards, f"Two curated cards resolve to {card_id}")
        used_cards.add(card_id)
        source_node = metadata[source["nodeId"]]
        payload.update(curatedCardId=source["id"], textbookPage=source_node["textbookPage"])
        if "requiredRecitation" in source_node:
            payload["requiredRecitation"] = source_node["requiredRecitation"]
        order = source["sortOrder"]
        write_row(db, "learning_items", {
            "id": item_id, "textbook_id": book_id, "node_id": node_id, "template_type": template,
            "business_key": key, "payload_json": render(payload), "sort_order": order, "archived": 0,
        }, now)
        write_row(db, "learning_cards", {
            "id": card_id, "item_id": item_id, "textbook_id": book_id, "node_id": node_id,
            "card_type": source["cardType"], "prompt_json": render(prompt), "answer_json": render(answer),
            "sort_order": order, "archived": 0,
        }, now)
        items.append({"id": item_id, "textbookId": book_id, "nodeId": node_id, "templateType": template,
                      "businessKey": key, "payload": payload, "sortOrder": order, "archived": False})
        cards.append({"id": card_id, "itemId": item_id, "textbookId": book_id, "nodeId": node_id,
                      "templateType": template, "cardType": source["cardType"], "prompt": prompt,
                      "answer": answer, "sortOrder": order, "archived": False})
        if existing is not None and template == "word" and json.loads(existing["answer_json"])["hanzi"] != answer["hanzi"]:
            print(f"  Corrected {card_id}: {json.loads(existing['answer_json'])['hanzi']} → {answer['hanzi']}")

    retired = [row for row in previous_cards if row["id"] not in used_cards and not row["archived"]]
    for row in retired:
        print(f"  Archive {row['id']}: {row['business_key']}")
        db.execute("UPDATE learning_cards SET archived=1, updated_at=? WHERE id=?", (now, row["id"]))
    # Also cover draft items without cards. Archived cards and their original nodes remain in the database.
    active_items = {item["id"] for item in items}
    db.executemany("UPDATE learning_items SET archived=1, updated_at=? WHERE id=?", (
        (now, row["id"]) for row in db.execute(
            "SELECT id FROM learning_items WHERE textbook_id=? AND archived=0", (book_id,)
        ).fetchall() if row["id"] not in active_items
    ))
    require(db.execute("SELECT COUNT(*) FROM learning_cards WHERE textbook_id=? AND archived=0", (book_id,)).fetchone()[0]
            == len(cards), f"Active card count mismatch for {book_id}")
    print(f"{book_id}: {len(nodes)} nodes, {len(cards)} cards, {reused} IDs reused, "
          f"{len(cards) - reused} new, {len(retired)} archived")
    return {"textbook": book, "nodes": nodes, "items": items, "cards": cards}


def publish_deck(db, snapshot, publisher, now):
    book = snapshot["textbook"]
    book_id = book["id"]
    current = db.execute("SELECT published_version, status FROM learning_textbooks WHERE id=?", (book_id,)).fetchone()
    version = current["published_version"]
    if version:
        previous = db.execute("""
            SELECT content_json FROM learning_textbook_versions WHERE textbook_id=? AND version=?
        """, (book_id, version)).fetchone()
        require(previous is not None, f"Missing current snapshot for {book_id} v{version}")
        content = json.loads(previous["content_json"])
        if all(content["textbook"].get(k) == v for k, v in book.items()) and all(
            content[k] == snapshot[k] for k in ("nodes", "items", "cards")
        ):
            print(f"  Identical published content: v{version} ({current['status']})")
            return
    require(current["status"] != "archived", f"Restore the archived textbook before publishing: {book_id}")
    version += 1
    count = len(snapshot["cards"])
    book.update(publishedVersion=version, status="published", cardCount=count, updatedAt=now)
    snapshot["version"] = version
    content = render(snapshot)
    digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
    db.execute("""
        INSERT INTO learning_textbook_versions
            (textbook_id, version, sha256, card_count, content_json, published_by, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (book_id, version, digest, count, content, publisher, now))
    db.execute("UPDATE learning_textbooks SET published_version=?, status='published', updated_at=? WHERE id=?",
               (version, now, book_id))
    print(f"  Snapshot v{version}, SHA-256 {digest}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True, type=Path, help="Existing SQLite database")
    parser.add_argument("--apply", action="store_true", help="Commit both published decks (requires --publish-by)")
    parser.add_argument("--publish-by", metavar="PARENT_ID", help="Create version snapshots using this existing parent account")
    args = parser.parse_args()
    if args.apply and args.publish_by is None:
        parser.error("--apply requires --publish-by so the live cards and published versions stay in sync")
    try:
        decks = read_decks()
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        uri = args.db.resolve(strict=True).as_uri() + "?mode=rw"
        with closing(sqlite3.connect(uri, uri=True)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            if args.publish_by is not None:
                require(db.execute("SELECT 1 FROM users WHERE id=? AND role='parent'", (args.publish_by,)).fetchone(),
                        "--publish-by must identify an existing parent account")
            for deck in decks:
                snapshot = import_deck(db, deck, now)
                if args.publish_by is not None:
                    publish_deck(db, snapshot, args.publish_by, now)
            require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "Database foreign key check failed")
            if not args.apply:
                db.rollback()
        print("Committed both decks." if args.apply else "Preview complete. Transaction rolled back.")
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
