#!/usr/bin/env python3
"""Convert the top-rated AnkiWeb CET-4 deck (.apkg) into Review textbook cards and import/publish to SQLite."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import html
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import zipfile

TEXTBOOK_ID = "tb_cet4_core_anki"
SUBJECT_ID = "english"
STAGE = "extra"
GRADE_LABEL = "大学四级"
PUBLISHER = "CET-4"
TITLE = "大学英语四级（CET-4）核心词汇"
DESCRIPTION = "精选自 AnkiWeb 高分四级词库，按 List 分组，含英美音标、词性、中文释义与英文例句。"
LIST_SIZE = 100

TAG_RE = re.compile(r"<[^>]+>")
POS_RE = re.compile(r"\b(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|int|aux|modal|abbr|phr)\.", re.I)


def clean_html(raw: str) -> str:
    if not raw:
        return ""
    text = re.sub(r"<br\s*/?>", "\n", raw, flags=re.I)
    text = TAG_RE.sub("", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ").replace("\r", "")
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.split("\n")]
    return "\n".join(line for line in lines if line)


def parse_meaning_and_pos(raw_zh: str) -> tuple[str, str]:
    cleaned = clean_html(raw_zh)
    if not cleaned:
        return "", ""
    parts = [p.strip() for p in cleaned.split("\n") if p.strip()]
    pos_list = []
    for p in parts:
        m = POS_RE.match(p)
        if m:
            tag = m.group(0).lower()
            if tag not in pos_list:
                pos_list.append(tag)
    pos = " / ".join(pos_list[:4])
    zh = "；".join(parts)
    if len(zh) > 120:
        zh = zh[:117].rstrip("；;，, ") + "…"
    return zh, pos


def parse_phonetic(raw_ph: str) -> str:
    cleaned = clean_html(raw_ph).replace("\n", " ")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def parse_first_example(raw_ex: str) -> str:
    cleaned = clean_html(raw_ex)
    if not cleaned:
        return ""
    first = cleaned.split("\n")[0].strip()
    first = re.sub(r"^\(\d+\)\s*", "", first).strip()
    if len(first) > 180:
        first = first[:177].rstrip() + "…"
    return first


def parse_apkg(apkg_path: Path) -> list[dict]:
    with zipfile.ZipFile(apkg_path) as zf:
        names = zf.namelist()
        db_name = "collection.anki21" if "collection.anki21" in names else "collection.anki2"
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp.write(zf.read(db_name))
            tmp_path = tmp.name

    entries = []
    seen = set()
    try:
        conn = sqlite3.connect(tmp_path)
        for (flds,) in conn.execute("SELECT flds FROM notes ORDER BY id ASC"):
            fields = flds.split("\x1f")
            if len(fields) < 6:
                continue
            word = clean_html(fields[0]).strip()
            if not word or not re.search(r"[A-Za-z]", word):
                continue
            key = word.lower()
            if key in seen:
                continue
            phonetic = parse_phonetic(fields[4])
            zh, pos = parse_meaning_and_pos(fields[5])
            if not zh:
                continue
            example = parse_first_example(fields[6]) if len(fields) > 6 else ""
            seen.add(key)
            entries.append({
                "word": word,
                "phonetic": phonetic,
                "pos": pos,
                "zh": zh,
                "example": example,
            })
        conn.close()
    finally:
        os.unlink(tmp_path)

    entries.sort(key=lambda x: x["word"].lower())
    return entries


def build_deck(entries: list[dict]) -> dict:
    nodes = []
    cards = []
    global_order = 0

    for idx in range(0, len(entries), LIST_SIZE):
        chunk = entries[idx : idx + LIST_SIZE]
        list_num = idx // LIST_SIZE + 1
        first_letter = chunk[0]["word"][0].upper()
        last_letter = chunk[-1]["word"][0].upper()
        span = first_letter if first_letter == last_letter else f"{first_letter}–{last_letter}"
        node_id = f"nd_cet4_l{list_num:02d}"
        node_title = f"List {list_num:02d}（{span} · {len(chunk)} 词）"
        nodes.append({
            "id": node_id,
            "textbookId": TEXTBOOK_ID,
            "title": node_title,
            "sortOrder": list_num,
        })
        for w in chunk:
            global_order += 1
            slug = hashlib.sha1(w["word"].lower().encode("utf-8")).hexdigest()[:12]
            item_id = f"it_cet4_{slug}"
            card_id = f"cd_cet4_{slug}"
            meta_parts = ["CET-4", f"List {list_num:02d}"]
            if w["pos"]:
                meta_parts.append(w["pos"])
            prompt = {
                "zh": w["zh"],
                "meta": " · ".join(meta_parts),
            }
            answer = {
                "word": w["word"],
                "zh": w["zh"],
                "pos": w["pos"],
                "phonetic": w["phonetic"],
                "example": w["example"],
            }
            cards.append({
                "id": card_id,
                "itemId": item_id,
                "textbookId": TEXTBOOK_ID,
                "nodeId": node_id,
                "templateType": "english",
                "cardType": "default",
                "businessKey": w["word"].lower(),
                "prompt": prompt,
                "answer": answer,
                "sortOrder": global_order,
                "archived": False,
            })

    return {
        "textbook": {
            "id": TEXTBOOK_ID,
            "subjectId": SUBJECT_ID,
            "stage": STAGE,
            "gradeLabel": GRADE_LABEL,
            "publisher": PUBLISHER,
            "title": TITLE,
            "description": DESCRIPTION,
        },
        "nodes": nodes,
        "cards": cards,
    }


def render_json(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def import_to_db(deck: dict, db_path: Path) -> dict:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    tb = deck["textbook"]
    nodes = deck["nodes"]
    cards = deck["cards"]

    with closing(sqlite3.connect(str(db_path))) as conn:
        conn.row_factory = sqlite3.Row
        cur = conn.cursor()
        cur.execute("BEGIN IMMEDIATE")
        try:
            prev = cur.execute(
                "SELECT published_version FROM learning_textbooks WHERE id=?",
                (tb["id"],),
            ).fetchone()
            next_version = (prev["published_version"] if prev else 0) + 1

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
                payload = {"prompt": c["prompt"], "answer": c["answer"]}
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
                "nodes": nodes,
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
                VALUES (?, ?, ?, ?, ?, 'script:import_cet4_anki_cards', ?)
                """,
                (tb["id"], next_version, sha256, len(cards), content_json, now),
            )
            conn.commit()
            return {"version": next_version, "cards": len(cards), "nodes": len(nodes), "sha256": sha256}
        except Exception:
            conn.rollback()
            raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apkg", type=Path, help="Path to Anki .apkg file")
    parser.add_argument("--export-json", type=Path, help="Write parsed deck JSON to this path")
    parser.add_argument("--from-json", type=Path, help="Load deck JSON instead of parsing .apkg")
    parser.add_argument("--db", type=Path, help="Import and publish directly into SQLite DB")
    args = parser.parse_args()

    if args.from_json:
        deck = json.loads(args.from_json.read_text(encoding="utf-8"))
    elif args.apkg:
        entries = parse_apkg(args.apkg)
        deck = build_deck(entries)
    else:
        raise SystemExit("Provide --apkg or --from-json")

    print(f"Deck: {deck['textbook']['title']} ({deck['textbook']['id']})")
    print(f"Nodes: {len(deck['nodes'])}, Cards: {len(deck['cards'])}")
    print("Sample card 1:", json.dumps(deck["cards"][0], ensure_ascii=False))
    print("Sample card last:", json.dumps(deck["cards"][-1], ensure_ascii=False))

    if args.export_json:
        args.export_json.parent.mkdir(parents=True, exist_ok=True)
        args.export_json.write_text(render_json(deck), encoding="utf-8")
        print(f"Exported JSON to {args.export_json} ({args.export_json.stat().st_size} bytes)")

    if args.db:
        res = import_to_db(deck, args.db)
        print("IMPORTED & PUBLISHED:", json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
