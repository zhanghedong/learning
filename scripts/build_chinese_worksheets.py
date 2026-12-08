"""Build Chinese word worksheets (田字格) for GoodNotes, grade 8A midterm or grade 4A.

Two PDFs from the same word list, same numbering:
  练习：一、看拼音写词语（拼音在格子上方）；二、看释义写词语（释义里的词本身用 □ 遮掉，格子数=字数）
  答案：同样版式，格子里填好楷体字，也可以当字帖描红。

Usage: uv run --no-project --with reportlab python scripts/build_chinese_worksheets.py 8a sources/pep-chinese-grade8a-words.json
       uv run --no-project --with reportlab python scripts/build_chinese_worksheets.py 4a sources/pep-chinese-grade4a-words.json
"""
import json
import random
import re
import sys
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import cm
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "output" / "A4打印材料"
# 页眉标题、输出文件名前缀
GRADES = {
    "8a": ("八年级上册语文 · 期中字词", "八上语文期中字词"),
    "4a": ("四年级上册语文 · 字词", "四上语文字词"),
}

FONT = "ArialUnicode"  # 拼音带声调，正文
KAI = "Kaiti"          # 答案里的字
pdfmetrics.registerFont(TTFont(FONT, "/Library/Fonts/Arial Unicode.ttf"))
KAI_PATH = next(Path("/System/Library/AssetsV2").glob("com_apple_MobileAsset_Font*/*/AssetData/Kaiti.ttc"))
pdfmetrics.registerFont(TTFont(KAI, str(KAI_PATH), subfontIndex=0))  # Kaiti SC Regular

INK = HexColor("#222222")
MUTED = HexColor("#777777")
ACCENT = HexColor("#9E2A22")
BOX = HexColor("#C0504D")
GUIDE = HexColor("#E6B8B7")

PAGE_W, PAGE_H = A4
MARGIN = 1.6 * cm
WIDTH = PAGE_W - 2 * MARGIN
PUNCT = "，,。；;、"


def is_punct(ch):
    return ch in PUNCT


def syllables(word, pinyin):
    """每个汉字对应的拼音；对不上就返回 None，改成整词居中。"""
    parts = re.sub(f"[{PUNCT}]", " ", pinyin).split()
    chars = [c for c in word if not is_punct(c)]
    return parts if len(parts) == len(chars) else None


def mask(word, exp):
    """遮掉释义里的词本身，以及“逊，谦虚。”这种逐字注释开头的字。"""
    exp = exp.replace("～", "□").replace(word, "□" * len(word))
    out = []
    for seg in re.split(r"(?<=。)", exp):
        m = re.match(r"^([^，。“”]{1,2})，", seg)
        if m and all(c in word for c in m.group(1)):
            seg = "□" * len(m.group(1)) + seg[len(m.group(1)):]
        out.append(seg)
    return "".join(out)


class Sheet:
    def __init__(self, path, title, subtitle):
        self.c = canvas.Canvas(str(path), pagesize=A4)
        self.c.setTitle(f"{title} · {subtitle}")
        self.title = title
        self.subtitle = subtitle
        self.page = 0
        self.new_page()

    def new_page(self):
        if self.page:
            self.c.showPage()
        self.page += 1
        c = self.c
        c.setFillColor(MUTED)
        c.setFont(FONT, 8)
        c.drawCentredString(PAGE_W / 2, 0.9 * cm, f"{self.title} · {self.subtitle} · 第 {self.page} 页")
        self.y = PAGE_H - MARGIN

    def need(self, h):
        if self.y - h < 1.5 * cm:
            self.new_page()

    def heading(self, text, note=""):
        self.need(1.2 * cm)
        c = self.c
        c.setFillColor(ACCENT)
        c.setFont(FONT, 15)
        c.drawString(MARGIN, self.y - 15, text)
        if note:
            c.setFillColor(MUTED)
            c.setFont(FONT, 9)
            c.drawString(MARGIN + pdfmetrics.stringWidth(text, FONT, 15) + 10, self.y - 14, note)
        self.y -= 1.0 * cm

    def unit(self, text):
        self.need(0.9 * cm + 2.4 * cm)  # 标题不落在页底
        c = self.c
        c.setFillColor(INK)
        c.setFont(FONT, 11)
        c.drawString(MARGIN, self.y - 11, text)
        c.setStrokeColor(GUIDE)
        c.setLineWidth(0.6)
        c.line(MARGIN, self.y - 15, MARGIN + WIDTH, self.y - 15)
        self.y -= 0.75 * cm

    def grid(self, x, top, size, ch=None):
        """一个田字格；ch 有值时写进楷体字。"""
        c = self.c
        c.setStrokeColor(GUIDE)
        c.setLineWidth(0.5)
        c.setDash(2, 2)
        c.line(x, top - size / 2, x + size, top - size / 2)
        c.line(x + size / 2, top, x + size / 2, top - size)
        c.setDash()
        c.setStrokeColor(BOX)
        c.setLineWidth(0.9)
        c.rect(x, top - size, size, size)
        if ch:
            c.setFillColor(INK)
            fs = size * 0.78
            c.setFont(KAI, fs)
            c.drawCentredString(x + size / 2, top - size / 2 - fs * 0.36, ch)

    def boxes(self, x, top, size, word, answer, pys=None):
        """整词的格子，标点不占格。返回总宽。"""
        start = x
        i = 0
        for ch in word:
            if is_punct(ch):
                self.c.setFillColor(INK)
                self.c.setFont(KAI, size * 0.6)
                self.c.drawCentredString(x + 0.2 * cm, top - size + 2, ch)
                x += 0.4 * cm
                continue
            if pys:
                self.pinyin(x + size / 2, top + 4, pys[i], size)
            self.grid(x, top, size, ch if answer else None)
            x += size
            i += 1
        return x - start

    def pinyin(self, cx, baseline, text, max_w):
        fs = 10
        while fs > 6 and pdfmetrics.stringWidth(text, FONT, fs) > max_w:
            fs -= 0.5
        self.c.setFillColor(INK)
        self.c.setFont(FONT, fs)
        self.c.drawCentredString(cx, baseline, text)

    def num(self, x, top, size, n):
        self.c.setFillColor(MUTED)
        self.c.setFont(FONT, 8.5)
        self.c.drawRightString(x - 3, top - size / 2 - 3, f"{n}.")


def word_width(word, size):
    return sum(0.4 * cm if is_punct(ch) else size for ch in word)


def part_pinyin(sheet, units, answer):
    """一、看拼音写词语：按课排，一行放多个词。"""
    size = 1.3 * cm
    row_h = 0.55 * cm + size + 0.45 * cm
    num_w = 0.75 * cm
    gap = 0.55 * cm
    sheet.heading("一、看拼音写词语", "看拼音，在田字格里写出词语")
    n = 0
    for unit, words in units:
        sheet.unit(unit)
        x = MARGIN + num_w
        sheet.need(row_h)
        for w in words:
            n += 1
            ww = word_width(w["word"], size)
            if x + ww > MARGIN + WIDTH:
                sheet.y -= row_h
                sheet.need(row_h)
                x = MARGIN + num_w
            top = sheet.y - 0.55 * cm
            pys = syllables(w["word"], w["pinyin"])
            sheet.num(x, top, size, n)
            sheet.boxes(x, top, size, w["word"], answer, pys)
            if not pys:
                sheet.pinyin(x + ww / 2, top + 4, w["pinyin"], ww)
            x += ww + gap + num_w
        sheet.y -= row_h + 0.15 * cm


def part_meaning(sheet, units, answer):
    """二、看释义写词语：每行一个释义，格子靠右；同一单元内打乱顺序。"""
    size = 1.2 * cm
    num_w = 0.75 * cm
    box_w = 7 * size
    text_w = WIDTH - num_w - box_w - 0.5 * cm
    fs, leading = 10, 14
    sheet.new_page()
    sheet.heading("二、看释义写词语", "根据意思写出词语，格子数就是字数")
    n = 0
    for unit, words in units:
        sheet.unit(unit)
        for w in random.Random(unit).sample(words, len(words)):
            n += 1
            lines = simpleSplit(mask(w["word"], w["explanation"]), FONT, fs, text_w)
            h = max(size, len(lines) * leading) + 0.4 * cm
            sheet.need(h)
            top = sheet.y
            sheet.num(MARGIN + num_w, top, size, n)
            c = sheet.c
            c.setFillColor(INK)
            c.setFont(FONT, fs)
            ty = top - max(0, (size - len(lines) * leading) / 2) - fs
            for line in lines:
                c.drawString(MARGIN + num_w, ty, line)
                ty -= leading
            x = MARGIN + WIDTH - word_width(w["word"], size)
            sheet.boxes(x, top, size, w["word"], answer)
            sheet.y -= h


def group(words):
    units = []
    for w in words:
        if not units or units[-1][0] != w["unit"]:
            units.append((w["unit"], []))
        units[-1][1].append(w)
    return units


def main(grade, src):
    title, prefix = GRADES[grade]
    units = group(json.loads(Path(src).read_text(encoding="utf-8")))
    total = sum(len(ws) for _, ws in units)
    scope = "、".join(u.replace("第", "").replace("单元", "") for u, _ in units)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for answer, label in ((False, "练习"), (True, "答案")):
        path = OUT_DIR / f"{prefix}_{label}.pdf"
        sheet = Sheet(path, title, f"{label}（第{scope}单元 {total} 词）")
        part_pinyin(sheet, units, answer)
        part_meaning(sheet, units, answer)
        sheet.c.save()
        print(f"{path.relative_to(ROOT)}: {sheet.page} 页")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
