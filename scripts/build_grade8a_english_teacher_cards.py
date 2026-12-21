#!/usr/bin/env python3
"""Build and validate compact (~280-card) Review deck from Grade 8A English teacher Unit 1-5 docs.

Design:
- Drops Unit 4-5 word lists (95.4% already in tb_renai_en_8a_full).
- Drops phrases already in tb_renai_en_8a_full, proper nouns, trivial combinations, and merges synonyms.
- Folds phrases that are already practiced inside a kept sentence of the same unit into that sentence's
  `answer.example` box as `核心短语：...`, so every core phrase is highlighted without duplicate cards.
- Keeps phrases NOT covered by any kept sentence as standalone `核心短语` cards.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys

ROOT = Path(__file__).resolve().parent.parent
CURATED_DIR = ROOT / "sources/curated/renai-english-grade8a-teacher"
EXTRACTED_PATH = CURATED_DIR / "extracted.json"
CARDS_PATH = CURATED_DIR / "cards.json"
DEDUP_REPORT_PATH = CURATED_DIR / "dedup_report.json"
DEFAULT_DB = ROOT / "server/data/review-dev.db"

TEXTBOOK_ID = "tb_renai_en_8a_teacher"
SUBJECT_ID = "english"
STAGE = "junior"
GRADE_LABEL = "八年级上"
PUBLISHER = "仁爱版"
TITLE = "仁爱版英语八年级上 · 老师重点词句（Unit 1–5 精选版）"
DESCRIPTION = "根据老师发放的八年级上册 Unit 1–5 重点词句（答案版）精简整理：去重合并至 280 张高价值卡片，句子卡内置「核心短语」标注，未入句的核心词组独立成卡。"

KIND_LABELS = {
    "phrases": "独立核心短语",
    "sentences": "重点句子（含核心短语）",
}

KIND_META_LABELS = {
    "phrases": "核心短语",
    "sentences": "重点句子",
}

PHRASE_MERGES = {
    "make films": ("制作电影", "make / produce films"),
    "be interested in": ("对……感兴趣", "be / become interested in ..."),
    "one day": ("某一天", "one day / some day"),
    "not just ... but (also) ...": ("不仅……而且……", "not only / not just ... but (also) ..."),
    "take a rest": ("休息；休息一下", "take a rest / take a break"),
    "in one's twenties": ("在某人二十多岁/五十五岁左右时", "in one's twenties / mid-fifties"),
    "dream of doing sth.": ("梦想（做某事）", "dream of doing sth. / dream about"),
    "take photos for sb.": ("拍……的照片；为某人拍照", "take photos of ... / for sb."),
    "in the south of ...": ("在……南部 / 东南部", "in the south / south-east of ..."),
    "places of cultural interest": ("名胜古迹；文化名胜", "a place of (cultural) interest"),
}

PHRASE_DROP_MERGED = {
    "produce films",
    "become interested in ...",
    "some day",
    "not only ... but also ...",
    "take a break",
    "in one's mid-fifties",
    "dream about",
    "take photos of ...",
    "in the south-east of ...",
    "a place of interest",
    "a big crowd",
    "guide dogs",
}

PHRASE_DROP_PROPER = {
    "the Northern Song Dynasty",
    "Bird's Nest",
    "Big Ben",
    "the Great Wall",
    "Tian'anmen Square",
    "Beijing Olympic Park",
    "North America",
    "the Palace Museum",
    "the West Lake",
    "the Broken Bridge",
    "Beijing National Stadium",
    "the Sydney Opera House",
    "the Leaning Tower of Pisa",
    "Indian Ocean",
    "the Silk Road",
    "the Yellowstone National Park",
}

PHRASE_DROP_TRIVIAL = {
    "send letters",
    "a news reporter",
    "on the sofa",
    "on a farm",
    "play the piano",
    "watch movies",
    "a different idea",
    "a big change",
    "the fire station",
    "oil painting",
    "the gardening show",
    "see a doctor",
    "see the dentist",
    "have a headache",
    "have a stomachache",
    "have a toothache",
    "on hot days",
    "get some sleep",
    "a group of",
    "soft music",
    "feel calm",
    "feel lonely",
    "junior high school",
    "get a ticket",
    "in northern China",
    "square meters",
    "ride bicycles",
    "the whole",
    "go to the beach",
    "open a map of China",
    "on the wall",
    "send messages",
    "the ancient walls",
    "hot springs",
    "natural landscape",
}

SENTENCE_DROP_TRIVIAL = {
    "A director makes films.",
    "A postman sends letters.",
    "What's your dream job?",
    "I want to be an artist.",
    "Let me see.",
    "I am going to be a dancer.",
    "Of course, I will.",
    "No problem.",
    "That's correct.",
    "What a pity!",
    "What's wrong with you?",
    "Let me examine you.",
    "So, don't be lazy.",
    "I have the flu.",
    "You can have a try!",
    "What's the problem?",
    "That's all right.",
    "We visited the Yellowstone National Park.",
    "I like the natural landscape so much.",
}

IRREG = {
    "be": ["be", "am", "is", "are", "was", "were", "been", "being", "'m", "'s", "'re"],
    "have": ["have", "has", "had", "having", "'ve"],
    "had": ["had", "'d"],
    "do": ["do", "does", "did", "done", "doing"],
    "go": ["go", "goes", "went", "gone", "going"],
    "get": ["get", "gets", "got", "gotten", "getting"],
    "take": ["take", "takes", "took", "taken", "taking"],
    "make": ["make", "makes", "made", "making"],
    "give": ["give", "gives", "gave", "given", "giving"],
    "come": ["come", "comes", "came", "coming"],
    "see": ["see", "sees", "saw", "seen", "seeing"],
    "fall": ["fall", "falls", "fell", "fallen", "falling"],
    "feel": ["feel", "feels", "felt", "feeling"],
    "find": ["find", "finds", "found", "finding"],
    "keep": ["keep", "keeps", "kept", "keeping"],
    "lead": ["lead", "leads", "led", "leading"],
    "leave": ["leave", "leaves", "left", "leaving"],
    "lose": ["lose", "loses", "lost", "losing"],
    "meet": ["meet", "meets", "met", "meeting"],
    "pay": ["pay", "pays", "paid", "paying"],
    "put": ["put", "puts", "putting"],
    "run": ["run", "runs", "ran", "running"],
    "say": ["say", "says", "said", "saying"],
    "send": ["send", "sends", "sent", "sending"],
    "set": ["set", "sets", "setting"],
    "show": ["show", "shows", "showed", "shown", "showing"],
    "speak": ["speak", "speaks", "spoke", "spoken", "speaking"],
    "spread": ["spread", "spreads", "spreading"],
    "stand": ["stand", "stands", "stood", "standing"],
    "think": ["think", "thinks", "thought", "thinking"],
    "write": ["write", "writes", "wrote", "written", "writing"],
    "choose": ["choose", "chooses", "chose", "chosen", "choosing"],
    "become": ["become", "becomes", "became", "becoming"],
    "bring": ["bring", "brings", "brought", "bringing"],
    "build": ["build", "builds", "built", "building"],
    "hold": ["hold", "holds", "held", "holding"],
    "dream": ["dream", "dreams", "dreamed", "dreamt", "dreaming"],
    "learn": ["learn", "learns", "learned", "learnt", "learning"],
    "forget": ["forget", "forgets", "forgot", "forgotten", "forgetting"],
    "not": ["not", "n't", "don't", "doesn't", "didn't", "won't", "can't", "isn't", "aren't"],
    "can't": ["can't", "cannot", "couldn't"],
}


def norm_en(s: str) -> str:
    s = re.sub(r"\s*\(.*?\)", "", s)
    s = re.sub(r"\b(sb\.|sth\.|sp\.|one's|oneself)\b", "", s, flags=re.I)
    s = re.sub(r"[^a-z0-9\s]", " ", s.lower())
    return re.sub(r"\s+", " ", s).strip()


def word_forms(w: str) -> list[str]:
    w = w.lower()
    if w in IRREG:
        return IRREG[w]
    forms = {w, w + "s", w + "es", w + "ed", w + "d", w + "ing"}
    if w.endswith("e") and len(w) > 2:
        forms.add(w[:-1] + "ing")
    if w.endswith("y") and len(w) > 2:
        forms.add(w[:-1] + "ies")
        forms.add(w[:-1] + "ied")
    if len(w) >= 3 and w[-1] in "bdfgmnpt":
        forms.add(w + w[-1] + "ed")
        forms.add(w + w[-1] + "ing")
    return list(forms)


def phrase_variants(en: str) -> list[str]:
    if " / " in en and not re.search(r"sb\. / sth\.|sth\. / sb\.|be / make", en):
        parts = [p.strip() for p in en.split(" / ")]
        if len(parts) == 2 and " " not in parts[0]:
            rest = " ".join(parts[1].split()[1:])
            return [f"{parts[0]} {rest}".strip(), parts[1]]
        return parts
    return [en]


def extract_anchors(var: str) -> list[str]:
    s = re.sub(r"\(.*?\)", "", var)
    s = re.sub(r"\b(sb|sth|sp)\.", " ", s, flags=re.I)
    s = re.sub(r"\b(one's|oneself|doing|do)\b", " ", s, flags=re.I)
    s = re.sub(r"\.\.\.", " ", s)
    s = re.sub(r"\bto\s*$", "", s.strip(), flags=re.I)
    return re.findall(r"[a-z]+(?:'[a-z]+)?", s.lower())


def matches_sentence(phrase_en: str, sent_en: str) -> bool:
    s = sent_en.lower()
    for var in phrase_variants(phrase_en):
        anchors = extract_anchors(var)
        if not anchors:
            continue
        parts = []
        for a in anchors:
            pat_items = []
            for f in word_forms(a):
                if f.startswith("'") or f == "n't":
                    pat_items.append(re.escape(f) + r"\b")
                else:
                    pat_items.append(r"\b" + re.escape(f) + r"\b")
            parts.append("(?:" + "|".join(pat_items) + ")")
        regex = r"(?:[^a-z]+(?:[a-z']+[^a-z]+){0,5}?)".join(parts)
        if re.search(regex, s):
            return True
    return False


def load_existing_core_en(db_path: Path) -> set[str]:
    if not db_path.exists():
        return set()
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT answer_json FROM learning_cards WHERE textbook_id='tb_renai_en_8a_full' AND archived=0"
        ).fetchall()
        return {norm_en((json.loads(r[0]).get("word") or "").strip()) for r in rows if r[0]}
    finally:
        conn.close()


def build_bundle(db_path: Path = DEFAULT_DB) -> tuple[dict, dict]:
    extracted = json.loads(EXTRACTED_PATH.read_text(encoding="utf-8"))
    core_en = load_existing_core_en(db_path)

    nodes = []
    cards = []
    node_order = 0
    card_order = 0

    report = {
        "droppedWordsCount": 0,
        "droppedPhrasesDbOverlap": [],
        "droppedPhrasesMerged": [],
        "mergedPhrasesUpgraded": [],
        "droppedPhrasesProperNoun": [],
        "droppedPhrasesTrivial": [],
        "foldedPhrasesIntoSentences": [],
        "droppedSentencesTrivial": [],
    }

    for unit_obj in extracted["units"]:
        unit_name = unit_obj["unit"]
        unit_num = re.search(r"\d+", unit_name).group(0)

        for sec in unit_obj["sections"]:
            report["droppedWordsCount"] += len(sec["words"])

        # Step 1: Filter sentences for this unit
        kept_sentences = []
        for sec in unit_obj["sections"]:
            for item in sec["sentences"]:
                en = item["en"].strip()
                zh = item["zh"].strip()
                if en in SENTENCE_DROP_TRIVIAL:
                    report["droppedSentencesTrivial"].append(f"{unit_name} {sec['name']}: {en} ({zh})")
                    continue
                kept_sentences.append({
                    "sec": sec["name"],
                    "zh": zh,
                    "en": en,
                    "orig": item,
                    "corePhrases": [],
                })

        # Step 2: Filter & classify phrases for this unit
        # Also collect DB-overlap phrases solely for sentence-level 核心短语 annotation (without adding cards)
        annotatable_db_phrases = []
        candidate_phrases = []
        for sec in unit_obj["sections"]:
            sec_name = sec["name"]
            for item in sec["phrases"]:
                en = item["en"].strip()
                zh = item["zh"].strip()
                if en in PHRASE_DROP_MERGED:
                    report["droppedPhrasesMerged"].append(f"{unit_name} {sec_name}: {en} ({zh})")
                    continue
                if en in PHRASE_DROP_PROPER:
                    report["droppedPhrasesProperNoun"].append(f"{unit_name} {sec_name}: {en} ({zh})")
                    continue
                if en in PHRASE_DROP_TRIVIAL:
                    report["droppedPhrasesTrivial"].append(f"{unit_name} {sec_name}: {en} ({zh})")
                    continue
                if norm_en(en) in core_en:
                    report["droppedPhrasesDbOverlap"].append(f"{unit_name} {sec_name}: {en} ({zh})")
                    annotatable_db_phrases.append((zh, en))
                    continue
                if en in PHRASE_MERGES:
                    new_zh, new_en = PHRASE_MERGES[en]
                    report["mergedPhrasesUpgraded"].append(f"{unit_name} {sec_name}: {en} -> {new_en} ({new_zh})")
                    zh, en = new_zh, new_en
                candidate_phrases.append((sec_name, zh, en, item))

        # Step 3: Fold phrases covered by kept sentences into sentence cards' 核心短语 box
        standalone_phrases = []
        for sec_name, zh, en, orig in candidate_phrases:
            matched_any = False
            for s_obj in kept_sentences:
                if matches_sentence(en, s_obj["en"]):
                    matched_any = True
                    tag = f"{en}（{zh}）"
                    if tag not in s_obj["corePhrases"]:
                        s_obj["corePhrases"].append(tag)
            if matched_any:
                report["foldedPhrasesIntoSentences"].append(f"{unit_name} {sec_name}: {en} ({zh})")
            else:
                standalone_phrases.append((sec_name, zh, en, orig))

        # Also annotate sentences with DB-overlap core phrases (no extra cards, purely helpful highlight)
        for zh, en in annotatable_db_phrases:
            for s_obj in kept_sentences:
                if matches_sentence(en, s_obj["en"]):
                    tag = f"{en}（{zh}）"
                    if tag not in s_obj["corePhrases"]:
                        s_obj["corePhrases"].append(tag)

        # Step 4: Emit standalone phrase node + cards
        if standalone_phrases:
            node_order += 1
            node_id = f"nd_en8at_u{unit_num}_phrases"
            nodes.append({
                "id": node_id,
                "textbookId": TEXTBOOK_ID,
                "parentId": None,
                "title": f"{unit_name} · {KIND_LABELS['phrases']}（{len(standalone_phrases)}）",
                "sortOrder": node_order,
                "unit": unit_name,
                "kind": "phrases",
                "count": len(standalone_phrases),
            })
            for sec_name, zh, en, orig in standalone_phrases:
                card_order += 1
                key_source = f"{unit_name}|phrases|{en.lower()}"
                slug = hashlib.sha1(key_source.encode("utf-8")).hexdigest()[:12]
                cards.append({
                    "id": f"cd_en8at_{slug}",
                    "itemId": f"it_en8at_{slug}",
                    "textbookId": TEXTBOOK_ID,
                    "nodeId": node_id,
                    "templateType": "english",
                    "cardType": "default",
                    "businessKey": key_source,
                    "prompt": {
                        "zh": zh,
                        "meta": f"仁爱八上 · {unit_name} · {sec_name} · {KIND_META_LABELS['phrases']}",
                    },
                    "answer": {
                        "word": en,
                        "zh": zh,
                        "pos": "",
                        "phonetic": "",
                        "example": "",
                    },
                    "sortOrder": card_order,
                    "archived": False,
                })

        # Step 5: Emit sentence node + cards (with 核心短语 highlight in answer.example)
        if kept_sentences:
            node_order += 1
            node_id = f"nd_en8at_u{unit_num}_sentences"
            nodes.append({
                "id": node_id,
                "textbookId": TEXTBOOK_ID,
                "parentId": None,
                "title": f"{unit_name} · {KIND_LABELS['sentences']}（{len(kept_sentences)}）",
                "sortOrder": node_order,
                "unit": unit_name,
                "kind": "sentences",
                "count": len(kept_sentences),
            })
            for s_obj in kept_sentences:
                card_order += 1
                sec_name, zh, en, orig = s_obj["sec"], s_obj["zh"], s_obj["en"], s_obj["orig"]
                key_source = f"{unit_name}|sentences|{en.lower()}"
                slug = hashlib.sha1(key_source.encode("utf-8")).hexdigest()[:12]
                example_note = ""
                if s_obj["corePhrases"]:
                    example_note = "核心短语：" + " · ".join(s_obj["corePhrases"][:4])
                card = {
                    "id": f"cd_en8at_{slug}",
                    "itemId": f"it_en8at_{slug}",
                    "textbookId": TEXTBOOK_ID,
                    "nodeId": node_id,
                    "templateType": "english",
                    "cardType": "default",
                    "businessKey": key_source,
                    "prompt": {
                        "zh": zh,
                        "meta": f"仁爱八上 · {unit_name} · {sec_name} · {KIND_META_LABELS['sentences']}",
                    },
                    "answer": {
                        "word": en,
                        "zh": zh,
                        "pos": "",
                        "phonetic": "",
                        "example": example_note,
                    },
                    "sortOrder": card_order,
                    "archived": False,
                }
                if orig.get("properNouns"):
                    card["properNouns"] = orig["properNouns"]
                if orig.get("auditNote"):
                    card["auditNote"] = orig["auditNote"]
                cards.append(card)

    bundle = {
        "schemaVersion": 1,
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
    return bundle, report


def validate_bundle(bundle: dict) -> None:
    assert bundle["schemaVersion"] == 1
    tb = bundle["textbook"]
    nodes = bundle["nodes"]
    cards = bundle["cards"]

    assert tb["id"] == TEXTBOOK_ID
    assert len(nodes) == 10, f"Expected 10 nodes, got {len(nodes)}"
    assert len(cards) == 280, f"Expected 280 cards, got {len(cards)}"

    node_ids = [n["id"] for n in nodes]
    assert len(set(node_ids)) == len(node_ids), "Duplicate node IDs"
    assert [n["sortOrder"] for n in nodes] == list(range(1, len(nodes) + 1))

    card_ids = [c["id"] for c in cards]
    item_ids = [c["itemId"] for c in cards]
    bkeys = [c["businessKey"] for c in cards]
    assert len(set(card_ids)) == len(cards), "Duplicate card IDs"
    assert len(set(item_ids)) == len(cards), "Duplicate item IDs"
    assert len(set(bkeys)) == len(cards), "Duplicate business keys"
    assert [c["sortOrder"] for c in cards] == list(range(1, len(cards) + 1))
    assert set(node_ids) == {c["nodeId"] for c in cards}

    for c in cards:
        assert c["templateType"] == "english"
        assert c["prompt"]["zh"].strip(), f"Empty zh: {c['id']}"
        assert c["answer"]["word"].strip(), f"Empty en: {c['id']}"
        assert c["prompt"]["meta"].strip(), f"Empty meta: {c['id']}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Validate generated cards.json matches source")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="SQLite DB for existing core deck dedup")
    args = parser.parse_args()

    bundle, report = build_bundle(args.db)
    validate_bundle(bundle)
    rendered = json.dumps(bundle, ensure_ascii=False, indent=2) + "\n"

    if args.check:
        if not CARDS_PATH.exists():
            print(f"ERROR: {CARDS_PATH} does not exist. Run without --check first.", file=sys.stderr)
            sys.exit(1)
        if CARDS_PATH.read_text(encoding="utf-8") != rendered:
            print(f"ERROR: {CARDS_PATH} is out of date. Re-run build script.", file=sys.stderr)
            sys.exit(1)
        print(f"OK: {CARDS_PATH} verified ({len(bundle['nodes'])} nodes, {len(bundle['cards'])} cards).")
        return

    CARDS_PATH.parent.mkdir(parents=True, exist_ok=True)
    CARDS_PATH.write_text(rendered, encoding="utf-8")
    DEDUP_REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {CARDS_PATH} ({len(bundle['nodes'])} nodes, {len(bundle['cards'])} cards).")
    print(f"Wrote {DEDUP_REPORT_PATH}.")


if __name__ == "__main__":
    main()
