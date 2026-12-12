#!/usr/bin/env python3
"""Preview, publish, or verify the revised Minjiao Grade 4A English textbook."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

from import_grade8a_chinese_cards import BOOK_FIELDS, publish_deck, render, require, write_row


SOURCES = Path(__file__).resolve().parents[1] / "sources"
BOOK = {
    "id": "tb_minjiao_en_4a_2025",
    "subjectId": "english",
    "stage": "primary",
    "gradeLabel": "四年级上",
    "publisher": "闽教版",
    "title": "闽教版英语四年级上册",
    "description": "福建教育出版社 2025 年版。包含四个单元的词汇、短语和例句，以及故事词汇和补充词汇。",
}
UNITS = (
    ("Our School", 25, 11, 11),
    ("Daily Life", 27, 14, 10),
    ("Our Hobbies", 24, 9, 9),
    ("Chinese Festivals", 35, 10, 7),
)
BOOK_ID = BOOK["id"]


def load_snapshot():
    source = json.loads((SOURCES / "grade4_english_unit_vocab.json").read_text(encoding="utf-8"))
    translations = json.loads((SOURCES / "curated/grade4_english_translations.json").read_text(encoding="utf-8"))
    nodes, items, cards = [], [], []

    def add_node(key, title, entries):
        node_id = f"nd_mjen4a25_{key}"
        nodes.append({"id": node_id, "textbookId": BOOK_ID, "title": title, "sortOrder": len(nodes) + 1})
        seen = set()
        for kind, english, chinese, phonetic in entries:
            require(english.strip() == english and english and chinese.strip(), f"Incomplete entry in {title}")
            if english == "get up" and key == "u2" and kind == "phrase":
                require(english in seen and chinese == "起床", "The Unit 2 duplicate no longer matches")
                continue
            require(english not in seen, f"Duplicate entry in {title}: {english}")
            seen.add(english)
            order = len(cards) + 1
            entry_key = hashlib.sha256(english.encode("utf-8")).hexdigest()[:16]
            item_id = f"it_mjen4a25_{key}_{entry_key}"
            fields = {"textbookId": BOOK_ID, "nodeId": node_id, "templateType": "english",
                      "sortOrder": order, "archived": False}
            items.append({**fields, "id": item_id, "businessKey": english, "payload": {"kind": kind}})
            answer = {"word": english, "zh": chinese}
            if kind == "word":
                require(phonetic.startswith("/") and phonetic.endswith("/") and len(phonetic) > 2,
                        f"Missing or malformed IPA: {english}")
                answer["phonetic"] = phonetic
            cards.append({**fields, "id": f"cd_mjen4a25_{key}_{entry_key}", "itemId": item_id,
                          "cardType": "default", "prompt": {"word": english, "meta": title}, "answer": answer})

    def words(rows):
        return [("word", row["word"], row["meaning"], row["ipa"]) for row in rows]

    require("闽教版" in source["title"] and "四年级上册" in source["title"], "Unexpected source textbook")
    require(len(source["units"]) == len(UNITS) and set(translations) == {f"Unit {i}" for i in range(1, 5)},
            "Unexpected unit count or translations")
    for i, (unit, (topic, word_count, phrase_count, sentence_count)) in enumerate(zip(source["units"], UNITS), 1):
        unit_name = f"Unit {i}"
        require((unit["unit"], unit["topic"]) == (unit_name, topic), f"Unexpected unit: {unit_name}")
        require(len(unit["words"]) == word_count, f"Unexpected word count: {unit_name}")
        entries = words(unit["words"])
        for field, kind, count in (("phrases", "phrase", phrase_count), ("sentences", "sentence", sentence_count)):
            texts = unit[field]
            glosses = translations[unit_name][field]
            require(len(texts) == len(glosses) == count and set(texts) == set(glosses),
                    f"Translation coverage mismatch: {unit_name} {field}")
            entries.extend((kind, entry, glosses[entry], None) for entry in texts)
        add_node(f"u{i}", f"{unit_name} · {topic}", entries)

    story = source["story_time"]
    require(story["title"] == "The Tiger and the Monkey" and len(story["words"]) == 14, "Unexpected Story Time")
    require(len(source["additional_words"]) == 37, "Unexpected additional word count")
    add_node("story", f"Story Time · {story['title']}", words(story["words"]))
    add_node("extra", "Additional Words · 补充词汇", words(source["additional_words"]))
    require(len(cards) == len({card["id"] for card in cards}) == 242, "Invalid card IDs or total")
    return {"textbook": dict(BOOK), "nodes": nodes, "items": items, "cards": cards}


def create_rows(db, snapshot, now):
    write_row(db, "learning_textbooks", {"id": BOOK_ID, **{col: BOOK[key] for key, col in BOOK_FIELDS.items()}}, now)
    for node in snapshot["nodes"]:
        write_row(db, "learning_nodes", {
            "id": node["id"], "textbook_id": BOOK_ID, "parent_id": None,
            "title": node["title"], "sort_order": node["sortOrder"],
        }, now)
    for item in snapshot["items"]:
        write_row(db, "learning_items", {
            "id": item["id"], "textbook_id": BOOK_ID, "node_id": item["nodeId"],
            "template_type": item["templateType"], "business_key": item["businessKey"],
            "payload_json": render(item["payload"]), "sort_order": item["sortOrder"], "archived": 0,
        }, now)
    for card in snapshot["cards"]:
        write_row(db, "learning_cards", {
            "id": card["id"], "item_id": card["itemId"], "textbook_id": BOOK_ID, "node_id": card["nodeId"],
            "card_type": card["cardType"], "prompt_json": render(card["prompt"]),
            "answer_json": render(card["answer"]), "sort_order": card["sortOrder"], "archived": 0,
        }, now)


def verify(db, expected):
    row = db.execute("""
        SELECT v.version, v.sha256, v.card_count, v.content_json, v.published_at
        FROM learning_textbooks t JOIN learning_textbook_versions v
          ON v.textbook_id=t.id AND v.version=t.published_version
        WHERE t.id=? AND t.status='published'
    """, (BOOK_ID,)).fetchone()
    require(row is not None and row["version"] == 1 and row["card_count"] == len(expected["cards"]),
            "Unexpected published textbook version or card count")
    content = row["content_json"]
    require(hashlib.sha256(content.encode("utf-8")).hexdigest() == row["sha256"], "Snapshot hash mismatch")
    stored = json.loads(content)
    require(stored["version"] == 1 and stored["textbook"] == {
        **BOOK, "publishedVersion": 1, "status": "published", "cardCount": len(expected["cards"]),
        "updatedAt": row["published_at"],
    }, "Published metadata mismatch")
    for group in ("nodes", "items", "cards"):
        require(stored[group] == expected[group], f"Published {group} mismatch")
        table = f"learning_{group}"
        ids = [record[0] for record in db.execute(
            f"SELECT id FROM {table} WHERE textbook_id=? ORDER BY sort_order, id", (BOOK_ID,)
        )]
        require(ids == [entry["id"] for entry in expected[group]], f"Stored {group} IDs mismatch")
    print(f"Verified {BOOK_ID} v1: {len(stored['nodes'])} nodes, {row['card_count']} cards, SHA-256 {row['sha256']}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="Commit the new textbook and its published version")
    mode.add_argument("--verify", action="store_true", help="Verify the published version in read-only mode")
    args = parser.parse_args()
    try:
        snapshot = load_snapshot()
        mode = "ro" if args.verify else "rw"
        uri = f"{args.db.resolve(strict=True).as_uri()}?mode={mode}"
        with closing(sqlite3.connect(uri, uri=True, timeout=15)) as db, db:
            db.row_factory = sqlite3.Row
            if args.verify:
                db.execute("BEGIN")
                verify(db, snapshot)
                return 0
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            require(db.execute("""
                SELECT 1 FROM learning_textbooks WHERE id=? OR (subject_id=? AND title=?)
            """, (BOOK_ID, BOOK["subjectId"], BOOK["title"])).fetchone() is None,
                    "Textbook already exists. Use --verify to check the existing release.")
            parents = db.execute("SELECT id FROM users WHERE role='parent' LIMIT 2").fetchall()
            require(len(parents) == 1, "Expected exactly one existing parent account as publisher")
            now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            create_rows(db, snapshot, now)
            # The existing publisher adds version metadata in place.
            publish_deck(db, {**snapshot, "textbook": dict(BOOK)}, parents[0]["id"], now)
            verify(db, snapshot)
            require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "Database foreign key check failed")
            if not args.apply:
                db.rollback()
        print("Published." if args.apply else "Preview complete. Transaction rolled back.")
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
