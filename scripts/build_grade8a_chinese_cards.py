#!/usr/bin/env python3
"""Generate and validate Grade 8A Chinese learning cards from curated sources.

Reads ONLY from `sources/curated/pep-chinese-grade8a/{toc,words,recitations}.json`
and outputs `sources/curated/pep-chinese-grade8a/cards.json`.

Usage:
  python3 scripts/build_grade8a_chinese_cards.py
  python3 scripts/build_grade8a_chinese_cards.py --check
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CURATED_DIR = ROOT / "sources" / "curated" / "pep-chinese-grade8a"


def format_keyword_note(vocabs: list[dict]) -> str:
    parts = []
    for v in vocabs:
        word = v["word"].strip()
        exp = v["explanation"].strip()
        if word and exp:
            parts.append(f"【{word}】{exp}")
    return " ".join(parts)


def build_words_deck(toc: dict, words_data: dict) -> dict:
    # Build expected modern lesson order from toc.json
    expected_lessons = []
    for u in toc["units"]:
        for e in u["entries"]:
            if e["type"] == "modern":
                expected_lessons.append((u["unitNumber"], u["title"], e["lessonNumber"], e.get("shortTitle", e["title"]), e.get("duduxiePage", e["textbookPage"])))

    words_by_lesson: dict[int, list[dict]] = {}
    for w in words_data["words"]:
        words_by_lesson.setdefault(w["lessonNumber"], []).append(w)

    nodes = []
    cards = []
    card_seq = 0

    for node_order, (u_no, u_title, l_no, l_title, page_no) in enumerate(expected_lessons, 1):
        lesson_words = words_by_lesson.get(l_no, [])
        if not lesson_words:
            raise ValueError(f"Missing words for lesson {l_no} 《{l_title}》")
        node_id = f"nd_cn8a_l{l_no:02d}"
        node_title = f"{u_title} · 第{l_no}课 《{l_title}》"
        nodes.append({
            "id": node_id,
            "parentId": None,
            "title": node_title,
            "sortOrder": node_order,
            "textbookPage": page_no,
        })
        for w in lesson_words:
            card_seq += 1
            item_id = f"it_{w['id']}"
            card_id = f"cd_{w['id']}"
            assert w["word"] and w["pinyin"] and w["meaning"], f"Incomplete word record: {w}"
            cards.append({
                "id": card_id,
                "itemId": item_id,
                "nodeId": node_id,
                "templateType": "word",
                "cardType": "default",
                "businessKey": f"L{l_no:02d}|{w['word']}",
                "sortOrder": card_seq,
                "prompt": {
                    "pinyin": w["pinyin"],
                    "hint": "想一想这个词怎么写、是什么意思",
                    "meta": f"统编八上 · {u_title} · 第{l_no}课 《{l_title}》 · P{w['textbookPage']}",
                },
                "answer": {
                    "hanzi": w["word"],
                    "meaning": w["meaning"],
                    "example": w.get("example", ""),
                },
            })

    return {
        "textbookId": "tb_pep_cn_8a_full",
        "subjectId": "chinese",
        "stage": "junior",
        "gradeLabel": "八年级上",
        "publisher": "人教版（统编）",
        "title": "统编版语文八年级上·读读写写",
        "description": "严格按统编版八年级上册语文课本顺序整理的 18 课全册《读读写写》字词卡。",
        "nodes": nodes,
        "cards": cards,
    }


def build_poems_deck(rec_data: dict) -> dict:
    nodes = []
    cards = []
    card_seq = 0

    for g in rec_data["groups"]:
        g_order = g["groupOrder"]
        node_id = f"nd_poem8a_{g_order:02d}"
        node_title = f"{g['unit']} · {g['title']}"
        nodes.append({
            "id": node_id,
            "parentId": None,
            "title": node_title,
            "sortOrder": g_order,
            "textbookPage": g["textbookPage"],
            "requiredRecitation": g["requiredRecitation"],
        })

        for p in g["pieces"]:
            author_label = f"【{p['dynasty']}】{p['author']}" if p.get("dynasty") else p["author"]
            total_chunks = len(p["chunks"])
            # 1) Poem / prose recitation cards (by chunk)
            for ch in p["chunks"]:
                card_seq += 1
                c_idx = ch["chunkIndex"]
                title_display = f"{p['title']}（第{c_idx}段）" if total_chunks > 1 else p["title"]
                item_id = f"it_{p['id']}_c{c_idx}"
                card_id = f"cd_{p['id']}_c{c_idx}"
                note = format_keyword_note(ch.get("vocabulary", []))
                if not note and total_chunks == 1:
                    note = format_keyword_note(p.get("vocabulary", []))
                cards.append({
                    "id": card_id,
                    "itemId": item_id,
                    "nodeId": node_id,
                    "templateType": "poem",
                    "cardType": "default",
                    "businessKey": title_display,
                    "sortOrder": card_seq,
                    "prompt": {
                        "title": title_display,
                        "author": author_label,
                        "lines": ch["lines"],
                        "meta": f"统编八上 · {g['unit']} · {g['title']} · P{g['textbookPage']}",
                    },
                    "answer": {
                        "keywordNote": note,
                    },
                })

            # 2) Literary knowledge (dynasty / author / background) QA card
            card_seq += 1
            qa_item_id = f"it_{p['id']}_author"
            qa_card_id = f"cd_{p['id']}_author"
            detail_parts = []
            if p.get("authorBio"):
                detail_parts.append(p["authorBio"].strip())
            if p.get("background"):
                detail_parts.append(f"创作背景：{p['background'].strip()}")
            if p.get("significance"):
                detail_parts.append(f"作品价值：{p['significance'].strip()}")
            cards.append({
                "id": qa_card_id,
                "itemId": qa_item_id,
                "nodeId": node_id,
                "templateType": "qa",
                "cardType": "default",
                "businessKey": f"{p['shortTitle']}·作者",
                "sortOrder": card_seq,
                "prompt": {
                    "question": f"《{p['title']}》的朝代与作者是？",
                    "hint": "回忆朝代、作者及文学常识",
                    "meta": f"统编八上 · 文学常识 · {g['title']} · P{g['textbookPage']}",
                },
                "answer": {
                    "answer": author_label,
                    "detail": "\n".join(detail_parts),
                },
            })

    return {
        "textbookId": "tb_pep_poem_8a_full",
        "subjectId": "poem",
        "stage": "junior",
        "gradeLabel": "八年级上",
        "publisher": "人教版（统编）",
        "title": "统编版语文八年级上·古诗文（全册）",
        "description": "严格按统编版八年级上册语文课本顺序整理的 27 篇古诗文（含背诵分段卡、课下释词与文学常识卡）。",
        "nodes": nodes,
        "cards": cards,
    }


def validate_decks(decks: list[dict]) -> None:
    seen_card_ids = set()
    seen_item_ids = set()
    for deck in decks:
        node_ids = {n["id"] for n in deck["nodes"]}
        assert len(node_ids) == len(deck["nodes"]), f"Duplicate node IDs in {deck['textbookId']}"
        # Ensure nodes are strictly ordered by textbookPage
        pages = [n["textbookPage"] for n in deck["nodes"]]
        assert pages == sorted(pages), f"Nodes out of textbook page order in {deck['textbookId']}: {pages}"
        for c in deck["cards"]:
            assert c["nodeId"] in node_ids, f"Card {c['id']} references unknown node {c['nodeId']}"
            assert c["id"] not in seen_card_ids, f"Duplicate card ID {c['id']}"
            assert c["itemId"] not in seen_item_ids, f"Duplicate item ID {c['itemId']}"
            seen_card_ids.add(c["id"])
            seen_item_ids.add(c["itemId"])


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Verify cards.json matches curated inputs without writing")
    args = parser.parse_args()

    toc = json.loads((CURATED_DIR / "toc.json").read_text(encoding="utf-8"))
    words_data = json.loads((CURATED_DIR / "words.json").read_text(encoding="utf-8"))
    rec_data = json.loads((CURATED_DIR / "recitations.json").read_text(encoding="utf-8"))

    words_deck = build_words_deck(toc, words_data)
    poems_deck = build_poems_deck(rec_data)
    decks = [words_deck, poems_deck]
    validate_decks(decks)

    payload = {
        "schemaVersion": 1,
        "generatedBy": "scripts/build_grade8a_chinese_cards.py",
        "sourceDir": "sources/curated/pep-chinese-grade8a",
        "decks": decks,
    }
    rendered = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    out_path = CURATED_DIR / "cards.json"

    if args.check:
        if not out_path.exists() or out_path.read_text(encoding="utf-8") != rendered:
            print("ERROR: cards.json is out of date with curated sources.", file=sys.stderr)
            return 1
        print("OK: cards.json matches curated sources.")
    else:
        out_path.write_text(rendered, encoding="utf-8")
        print(f"Wrote {out_path}")

    for d in decks:
        print(f"  {d['textbookId']} ({d['title']}): {len(d['nodes'])} nodes / {len(d['cards'])} cards")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
