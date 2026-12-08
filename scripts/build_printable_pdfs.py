from reportlab.lib import colors
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from pypdf import PdfReader, PdfWriter
from reportlab.platypus import (
    KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)

from build_vocab_materials import OUT, UNITS


FONT_PATH = "/Library/Fonts/Arial Unicode.ttf"
FONT = "ArialUnicode"
pdfmetrics.registerFont(TTFont(FONT, FONT_PATH))

BLUE = HexColor("#1F4E78")
LIGHT_BLUE = HexColor("#DDEBF7")
PALE_YELLOW = HexColor("#FFF2CC")
LIGHT_GRAY = HexColor("#F2F2F2")
GRID = HexColor("#595959")
MUTED = HexColor("#666666")


def styles():
    return {
        "title": ParagraphStyle("title", fontName=FONT, fontSize=18, leading=23, textColor=BLUE,
                                alignment=TA_CENTER, spaceAfter=2),
        "subtitle": ParagraphStyle("subtitle", fontName=FONT, fontSize=9.5, leading=13, textColor=MUTED,
                                   alignment=TA_CENTER, spaceAfter=9),
        "unit": ParagraphStyle("unit", fontName=FONT, fontSize=12.5, leading=16, textColor=BLUE,
                               spaceBefore=8, spaceAfter=4),
        "body": ParagraphStyle("body", fontName=FONT, fontSize=8.5, leading=11, textColor=colors.black),
        "body_center": ParagraphStyle("body_center", parent=ParagraphStyle("body", fontName=FONT), fontSize=8.5,
                                      leading=11, alignment=TA_CENTER),
        "small": ParagraphStyle("small", fontName=FONT, fontSize=8, leading=10, textColor=MUTED),
        "quiz_title": ParagraphStyle("quiz_title", fontName=FONT, fontSize=17, leading=22, textColor=BLUE,
                                     alignment=TA_CENTER, spaceAfter=3),
        "quiz_subtitle": ParagraphStyle("quiz_subtitle", fontName=FONT, fontSize=10.5, leading=14,
                                        textColor=HexColor("#555555"), alignment=TA_CENTER, spaceAfter=8),
        "quiz_instruction": ParagraphStyle("quiz_instruction", fontName=FONT, fontSize=9, leading=12,
                                           textColor=MUTED, spaceBefore=7, spaceAfter=5),
        "quiz_prompt": ParagraphStyle("quiz_prompt", fontName=FONT, fontSize=10, leading=13, alignment=TA_CENTER),
        "quiz_num": ParagraphStyle("quiz_num", fontName=FONT, fontSize=10, leading=13, alignment=TA_CENTER),
    }


def p(text, style):
    return Paragraph(text.replace("&", "&amp;"), style)


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont(FONT, 8)
    canvas.setFillColor(HexColor("#808080"))
    canvas.drawCentredString(A4[0] / 2, 0.7 * cm, f"英语单词学习与默写 · Unit 1-4 · 第 {doc.page} 页")
    canvas.restoreState()


def table_style(header=True, padding=4):
    commands = [
        ("GRID", (0, 0), (-1, -1), 0.45, GRID),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), padding),
        ("RIGHTPADDING", (0, 0), (-1, -1), padding),
        ("TOPPADDING", (0, 0), (-1, -1), padding),
        ("BOTTOMPADDING", (0, 0), (-1, -1), padding),
    ]
    if header:
        commands += [
            ("BACKGROUND", (0, 0), (-1, 0), LIGHT_BLUE),
            ("TEXTCOLOR", (0, 0), (-1, 0), BLUE),
            ("FONTNAME", (0, 0), (-1, 0), FONT),
        ]
    return TableStyle(commands)


def study_unit(name, items, st):
    heading = p(f"<b>{name}</b>　<font color='#666666'>本单元 {len(items)} 个词/短语</font>", st["unit"])
    data = [[p("<b>英文</b>", st["body_center"]), p("<b>中文</b>", st["body_center"]),
             p("<b>记忆钥匙</b>", st["body_center"]), p("<b>读一读</b>", st["body_center"])]]
    for en, zh, tip, example in items:
        data.append([p(f"<b>{en}</b>", st["body_center"]), p(zh, st["body_center"]), p(tip, st["body"]), p(example, st["body"])])
    t = Table(data, colWidths=[2.1*cm, 2.2*cm, 5.1*cm, 4.0*cm], repeatRows=1, hAlign="LEFT")
    t.setStyle(table_style())
    return [heading, t, Spacer(1, 1.5)]


def build_study_pdf():
    st = styles()
    doc = SimpleDocTemplate(str(OUT / "Unit1-4_单词记忆学习单.pdf"), pagesize=A4,
                            leftMargin=1.35*cm, rightMargin=1.35*cm,
                            topMargin=1.25*cm, bottomMargin=1.35*cm)
    story = [
        p("<b>Unit 1-4 英语单词记忆学习单</b>", st["title"]),
        p("测试范围：49 个单词/短语 · 先读、再遮住中文说英文、最后默写", st["subtitle"]),
    ]
    routine = Table([[p("<b>每天 15 分钟：</b>① 大声读英文和中文　② 看中文说英文　③ 遮住答案写一遍　④ 把错词圈出来，睡前再读一次", st["body"])]], colWidths=[13.4*cm])
    routine.setStyle(TableStyle([
        ("BOX", (0, 0), (-1, -1), .55, HexColor("#B28A00")),
        ("BACKGROUND", (0, 0), (-1, -1), PALE_YELLOW),
        ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story += [routine, Spacer(1, 2)]
    for index, (name, items) in enumerate(UNITS):
        if index == 2:
            story.append(PageBreak())
        story.extend(study_unit(name, items, st))
    story.append(p("<b>数字特别记忆</b>　<font color='#666666'>13-19 和整十最容易混</font>", st["unit"]))
    notes = [
        [p("<b>规律</b>", st["body_center"]), p("<b>要特别注意</b>", st["body_center"])],
        [p("<b>13-19：大多以 -teen 结尾</b>", st["body"]), p("thirteen / fifteen / eighteen / nineteen 的词形要单独多写一遍。", st["body"])],
        [p("<b>30、40、50：以 -ty 结尾</b>", st["body"]), p("thirty（不是 threety）、forty（four 去 u）、fifty（不是 fivety）。", st["body"])],
        [p("<b>小诀窍</b>", st["body"]), p("看到 -teen 想“十几”；看到 -ty 想“几十”。先分清，再拼写。", st["body"])],
    ]
    nt = Table(notes, colWidths=[4.0*cm, 9.4*cm], repeatRows=1, hAlign="LEFT")
    nt.setStyle(table_style())
    story.append(nt)
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


def quiz_page(name, items, st):
    story = [
        p("<b>Unit 1-4 英语单词默写卷</b>", st["quiz_title"]),
        p(f"<b>{name}</b>　·　中文 → 英文　·　共 {len(items)} 题", st["quiz_subtitle"]),
    ]
    meta = Table([[p("<b>姓名：________________</b>", st["body_center"]), p("<b>日期：________________</b>", st["body_center"]),
                   p(f"<b>得分：______ / {len(items)}</b>", st["body_center"]) ]], colWidths=[4.7*cm, 4.7*cm, 4.0*cm])
    meta.setStyle(TableStyle([
        ("GRID", (0, 0), (-1, -1), .45, GRID), ("BACKGROUND", (0, 0), (-1, -1), LIGHT_GRAY),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.extend([meta, p("要求：请根据中文提示，写出正确的英文单词或短语；字母要清楚，短语中的空格不能漏。", st["quiz_instruction"])])
    data = [[p("<b>序号</b>", st["body_center"]), p("<b>中文提示</b>", st["body_center"]), p("<b>默写英文</b>", st["body_center"])]]
    for number, (_, zh, _, _) in enumerate(items, 1):
        data.append([p(str(number), st["quiz_num"]), p(zh, st["quiz_prompt"]), ""])
    row_heights = [0.7*cm] + [1.12*cm] * len(items)
    quiz = Table(data, colWidths=[1.2*cm, 4.1*cm, 8.1*cm], rowHeights=row_heights, repeatRows=1, hAlign="LEFT")
    quiz.setStyle(table_style())
    # Light, long writing rules inside the response column.
    for row in range(1, len(items) + 1):
        quiz.setStyle(TableStyle([("LINEBELOW", (2, row), (2, row), .65, HexColor("#808080"))]))
    story += [quiz, Spacer(1, 3), p("本单元完成！请把不会的词圈出来，再写一遍。", st["small"])]
    return story


def build_quiz_pdf():
    """Draw the four test pages directly so every unit has one stable A4 page."""
    file_path = str(OUT / "Unit1-4_英语单词默写卷.pdf")
    page_w, page_h = A4
    left = 1.35 * cm
    right = page_w - 1.35 * cm
    widths = [1.2 * cm, 4.1 * cm, 8.1 * cm]
    x = [left, left + widths[0], left + widths[0] + widths[1], right]
    page_dir = OUT.parent / "tmp" / "quiz_pages"
    page_dir.mkdir(parents=True, exist_ok=True)

    def center(text, x0, x1, baseline, size, color=colors.black):
        c.setFillColor(color)
        c.setFont(FONT, size)
        c.drawCentredString((x0 + x1) / 2, baseline, text)

    for page_number, (name, items) in enumerate(UNITS, 1):
        page_path = page_dir / f"unit_{page_number}.pdf"
        c = canvas.Canvas(str(page_path), pagesize=A4)
        c.setFillColor(BLUE)
        c.setFont(FONT, 17)
        c.drawCentredString(page_w / 2, page_h - 1.65 * cm, "Unit 1-4 英语单词默写卷")
        c.setFillColor(HexColor("#555555"))
        c.setFont(FONT, 10.5)
        c.drawCentredString(page_w / 2, page_h - 2.35 * cm, f"{name} · 中文 → 英文 · 共 {len(items)} 题")

        meta_y = page_h - 3.55 * cm
        meta_widths = [4.7 * cm, 4.7 * cm, 4.0 * cm]
        mx = [left, left + meta_widths[0], left + meta_widths[0] + meta_widths[1], right]
        c.setFillColor(LIGHT_GRAY)
        c.rect(left, meta_y, right - left, 0.75 * cm, stroke=0, fill=1)
        c.setStrokeColor(GRID)
        c.setLineWidth(.45)
        c.rect(left, meta_y, right - left, 0.75 * cm, stroke=1, fill=0)
        for divider in mx[1:-1]:
            c.line(divider, meta_y, divider, meta_y + .75 * cm)
        center("姓名：________________", mx[0], mx[1], meta_y + .25 * cm, 8.7)
        center("日期：________________", mx[1], mx[2], meta_y + .25 * cm, 8.7)
        center(f"得分：______ / {len(items)}", mx[2], mx[3], meta_y + .25 * cm, 8.7)

        c.setFillColor(MUTED)
        c.setFont(FONT, 8.8)
        c.drawString(left, meta_y - .62 * cm, "要求：请根据中文提示，写出正确的英文单词或短语；字母要清楚，短语中的空格不能漏。")

        top = meta_y - 1.05 * cm
        header_h = .7 * cm
        row_h = 1.12 * cm
        bottom = top - header_h - len(items) * row_h
        c.setFillColor(LIGHT_BLUE)
        c.rect(left, top - header_h, right - left, header_h, stroke=0, fill=1)
        c.setStrokeColor(GRID)
        c.setLineWidth(.45)
        c.rect(left, bottom, right - left, top - bottom, stroke=1, fill=0)
        for divider in x[1:-1]:
            c.line(divider, bottom, divider, top)
        c.line(left, top - header_h, right, top - header_h)
        for index in range(len(items) + 1):
            y_line = top - header_h - index * row_h
            c.line(left, y_line, right, y_line)
        center("序号", x[0], x[1], top - .47 * cm, 9.2, BLUE)
        center("中文提示", x[1], x[2], top - .47 * cm, 9.2, BLUE)
        center("默写英文", x[2], x[3], top - .47 * cm, 9.2, BLUE)
        for index, (_, zh, _, _) in enumerate(items):
            row_top = top - header_h - index * row_h
            row_bottom = row_top - row_h
            baseline = (row_top + row_bottom) / 2 - 3
            center(str(index + 1), x[0], x[1], baseline, 10)
            center(zh, x[1], x[2], baseline, 10)
            c.setStrokeColor(HexColor("#808080"))
            c.setLineWidth(.65)
            c.line(x[2] + .28 * cm, row_bottom + .30 * cm, x[3] - .28 * cm, row_bottom + .30 * cm)
        c.setFillColor(MUTED)
        c.setFont(FONT, 8.2)
        c.drawString(left, bottom - .42 * cm, "本单元完成！请把不会的词圈出来，再写一遍。")
        c.setFillColor(HexColor("#808080"))
        c.setFont(FONT, 8)
        c.drawCentredString(page_w / 2, .7 * cm, f"英语单词学习与默写 · Unit 1-4 · 第 {page_number} 页")
        c.save()
    writer = PdfWriter()
    for page_number in range(1, len(UNITS) + 1):
        writer.add_page(PdfReader(str(page_dir / f"unit_{page_number}.pdf")).pages[0])
    with open(file_path, "wb") as output_stream:
        writer.write(output_stream)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    build_study_pdf()
    build_quiz_pdf()
    print("Created PDFs:")
    for path in sorted(OUT.glob("*.pdf")):
        print(path)
