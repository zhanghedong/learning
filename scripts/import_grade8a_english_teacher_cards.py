#!/usr/bin/env python3
"""Dry-run preview or atomically import & publish Grade 8A English Teacher Unit 1-5 cards."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

from build_grade8a_english_teacher_cards import CARDS_PATH, validate_bundle


def render_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def resolve_publisher(cur, explicit_id: str | None) -> str:
    if explicit_id:
        row = cur.execute("SELECT id FROM users WHERE id=?", (explicit_id,)).fetchone()
        if not row:
            raise ValueError(f"User ID not found in DB: {explicit_id}")
        return row["id"]
    row = cur.execute("SELECT id FROM users WHERE role='parent' ORDER BY created_at ASC LIMIT 1").fetchone()
    if not row:
        raise ValueError("No parent user found in DB; pass --publish-by <user_id>")
    return row["id"]


def run_import(db_path: Path, apply: bool, publish_by: str | None) -> None:
    bundle = json.loads(CARDS_PATH.read_text(encoding="utf-8"))
    validate_bundle(bundle)
    tb = bundle["textbook"]
    nodes = bundle["nodes"]
    cards = bundle["cards"]
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with closing(sqlite3.connect(str(db_path))) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        cur = conn.cursor()
        publisher_id = resolve_publisher(cur, publish_by)

        prev = cur.execute(
            "SELECT published_version, status FROM learning_textbooks WHERE id=?",
            (tb["id"],),
        ).fetchone()
        next_version = (prev["published_version"] if prev else 0) + 1

        existing_card_ids = {
            r["id"]
            for r in cur.execute("SELECT id FROM learning_cards WHERE textbook_id=?", (tb["id"],)).fetchall()
        }
        new_count = sum(1 for c in cards if c["id"] not in existing_card_ids)
        reuse_count = len(cards) - new_count

        print(f"Target DB    : {db_path}")
        print(f"Textbook     : {tb['id']} | {tb['title']}")
        print(f"Status       : {'EXISTS (v' + str(prev['published_version']) + ')' if prev else 'NEW'} -> v{next_version}")
        print(f"Published by : {publisher_id}")
        print(f"Nodes        : {len(nodes)}")
        print(f"Cards        : {len(cards)} (new={new_count}, update/reuse={reuse_count})")
        for n in nodes:
            print(f"  [{n['sortOrder']:02d}] {n['id']:22s} | {n['title']}")

        if not apply:
            print("\n[DRY-RUN] No changes written to database. Pass --apply to import and publish.")
            return

        cur.execute("BEGIN IMMEDIATE")
        try:
            cur.execute(
                """
                INSERT INTO learning_textbooks
                  (id, subject_id, stage, grade_label, publisher, title, description, published_version, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  subject_id=excluded.subject_id,
                  stage=excluded.stage,
                  grade_label=excluded.grade_label,
                  publisher=excluded.publisher,
                  title=excluded.title,
                  description=excluded.description,
                  published_version=excluded.published_version,
                  status='published',
                  updated_at=excluded.updated_at
                """,
                (
                    tb["id"], tb["subjectId"], tb["stage"], tb["gradeLabel"],
                    tb["publisher"], tb["title"], tb["description"],
                    next_version, now, now,
                ),
            )

            for n in nodes:
                cur.execute(
                    """
                    INSERT INTO learning_nodes (id, textbook_id, parent_id, title, sort_order, created_at, updated_at)
                    VALUES (?, ?, NULL, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                      title=excluded.title,
                      sort_order=excluded.sort_order,
                      updated_at=excluded.updated_at
                    """,
                    (n["id"], tb["id"], n["title"], n["sortOrder"], now, now),
                )

            for c in cards:
                payload = {
                    "prompt": c["prompt"],
                    "answer": c["answer"],
                    "curatedCardId": c["id"],
                }
                cur.execute(
                    """
                    INSERT INTO learning_items
                      (id, textbook_id, node_id, template_type, business_key, payload_json, sort_order, archived, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                      node_id=excluded.node_id,
                      template_type=excluded.template_type,
                      business_key=excluded.business_key,
                      payload_json=excluded.payload_json,
                      sort_order=excluded.sort_order,
                      archived=0,
                      updated_at=excluded.updated_at
                    """,
                    (
                        c["itemId"], tb["id"], c["nodeId"], c["templateType"],
                        c["businessKey"], render_json(payload), c["sortOrder"],
                        now, now,
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO learning_cards
                      (id, item_id, textbook_id, node_id, card_type, prompt_json, answer_json, sort_order, archived, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'default', ?, ?, ?, 0, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                      node_id=excluded.node_id,
                      prompt_json=excluded.prompt_json,
                      answer_json=excluded.answer_json,
                      sort_order=excluded.sort_order,
                      archived=0,
                      updated_at=excluded.updated_at
                    """,
                    (
                        c["id"], c["itemId"], tb["id"], c["nodeId"],
                        render_json(c["prompt"]), render_json(c["answer"]),
                        c["sortOrder"], now, now,
                    ),
                )

            snapshot = {
                "textbook": {
                    **tb,
                    "publishedVersion": next_version,
                    "status": "published",
                    "cardCount": len(cards),
                    "updatedAt": now,
                },
                "nodes": [
                    {
                        "id": n["id"],
                        "textbookId": tb["id"],
                        "title": n["title"],
                        "sortOrder": n["sortOrder"],
                    }
                    for n in nodes
                ],
                "cards": [
                    {
                        "id": c["id"],
                        "itemId": c["itemId"],
                        "textbookId": c["textbookId"],
                        "nodeId": c["nodeId"],
                        "templateType": c["templateType"],
                        "cardType": c["cardType"],
                        "prompt": c["prompt"],
                        "answer": c["answer"],
                        "sortOrder": c["sortOrder"],
                        "archived": False,
                    }
                    for c in cards
                ],
            }
            content_json = render_json(snapshot)
            sha256 = hashlib.sha256(content_json.encode("utf-8")).hexdigest()

            cur.execute(
                """
                INSERT INTO learning_textbook_versions
                  (textbook_id, version, sha256, card_count, content_json, published_by, published_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (tb["id"], next_version, sha256, len(cards), content_json, publisher_id, now),
            )
            conn.commit()
            print(f"\n[APPLIED] Imported & published {tb['id']} v{next_version} ({len(cards)} cards, sha256={sha256[:12]}...).")
        except Exception:
            conn.rollback()
            raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, required=True, help="Target SQLite DB path")
    parser.add_argument("--publish-by", type=str, default=None, help="Parent user ID for published_by")
    parser.add_argument("--apply", action="store_true", help="Commit changes to DB (default is dry-run)")
    args = parser.parse_args()
    run_import(args.db, args.apply, args.publish_by)


if __name__ == "__main__":
    main()
