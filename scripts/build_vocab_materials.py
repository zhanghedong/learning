from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


OUT = Path(__file__).resolve().parents[1] / "output" / "A4打印材料"

BLUE = "1F4E78"
LIGHT_BLUE = "DDEBF7"
PALE_YELLOW = "FFF2CC"
LIGHT_GRAY = "F2F2F2"
DARK = "1F1F1F"


UNITS = [
    ("Unit 1  Our Classroom", [
        ("see", "看见", "双 e 像两只眼睛：用眼睛 see。", "I see a tiger."),
        ("again", "再次", "想“再来一遍”：see you again。", "Read it again."),
        ("grade", "年级", "Grade 3 = 三年级。", "I am in Grade 3."),
        ("our", "我们的", "we（我们）变成 our（我们的）。", "This is our classroom."),
        ("classroom", "教室", "class（班级）+ room（房间）= 教室。", "Our classroom is big."),
        ("class", "班级；课", "一个班、也可以是一节课。", "This is my class."),
        ("chair", "椅子", "坐在 chair 上学习。", "A chair is here."),
        ("desk", "书桌", "书和本子放在 desk 上。", "This is my desk."),
        ("look", "瞧；看", "look = 看；要看某物常说 look at。", "Look! A tiger!"),
        ("look at", "看着", "look 后加 at，再加“看什么”。", "Look at the blackboard."),
        ("blackboard", "黑板", "black（黑）+ board（板）= 黑板。", "Read the blackboard."),
        ("read", "读；阅读", "read a book = 读书。", "Read after me."),
        ("after", "在……之后", "read after me = 跟着我读。", "After class, read."),
        ("tiger", "老虎", "想象一只条纹 tiger。", "I see a tiger."),
        ("isn't (= is not)", "不是", "is not 的短写：isn't。", "It isn't a desk."),
    ]),
    ("Unit 2  Our School", [
        ("that", "那", "that 指“那个/那边的”。", "That is our school."),
        ("cousin", "表（堂）兄弟姐妹", "不是亲兄弟姐妹，是 cousin。", "My cousin is here."),
        ("from", "来自", "be from = 来自……", "I am from China."),
        ("school", "学校", "go to school = 去学校。", "Our school is big."),
        ("playground", "操场", "play（玩）+ ground（地面）= 操场。", "Play in the playground."),
        ("big", "大的", "big 和 small（小的）相反。", "The school is big."),
        ("computer", "电脑", "computer room 里有 computer。", "This is a computer."),
        ("room", "房间", "classroom、computer room 都有 room。", "This room is big."),
        ("library", "图书馆", "借书、看书的地方：library。", "Read in the library."),
    ]),
    ("Unit 3  Numbers and Animals", [
        ("have", "有", "I have… = 我有……", "I have a cow."),
        ("farm", "农场", "cow、horse、sheep 在 farm。", "It is a farm."),
        ("dear", "亲爱的", "写信开头：Dear Mum。", "Dear Mum,"),
        ("thirteen", "十三", "13–19 大多以 -teen 结尾。", "thir + teen = thirteen"),
        ("cow", "奶牛", "农场里的 cow 会产奶。", "A cow is on the farm."),
        ("fourteen", "十四", "four + teen = fourteen。", "fourteen cows"),
        ("horse", "马", "农场里的 horse 跑得快。", "A horse is on the farm."),
        ("fifteen", "十五", "fif + teen = fifteen。", "fifteen sheep"),
        ("sheep", "绵羊", "一只羊、很多羊都说 sheep。", "A sheep is clever."),
        ("sixteen", "十六", "six + teen = sixteen。", "sixteen horses"),
        ("how much", "多少", "问数量/价钱：How much?", "How much is it?"),
        ("seventeen", "十七", "seven + teen = seventeen。", "seventeen cows"),
        ("twenty", "二十", "20 是 twenty，不用 -teen。", "twenty sheep"),
        ("eighteen", "十八", "eight 去 t + teen = eighteen。", "eighteen horses"),
        ("very", "非常", "very + 形容词：very big。", "It is very big."),
        ("clever", "聪明的", "a clever child = 聪明的孩子。", "The horse is clever."),
        ("nineteen", "十九", "nine 去 e + teen = nineteen。", "nineteen cows"),
    ]),
    ("Unit 4  Numbers and Time", [
        ("thirty", "三十", "thir + ty = thirty；注意不是 thirteen。", "thirty cows"),
        ("slow", "慢的", "slow 和 fast（快）相反。", "The horse is slow."),
        ("sleep", "睡觉", "sleep = 睡觉（动作）。", "I sleep at night."),
        ("have a sleep", "睡一觉", "have + a + sleep = 睡一觉。", "Have a sleep."),
        ("fifty", "五十", "fif + ty = fifty；注意不是 fifteen。", "fifty sheep"),
        ("winner", "获胜者", "win（赢）+ er（…的人）= 获胜者。", "You are a winner."),
        ("forty", "四十", "four 去 u + ty = forty。", "forty horses"),
        ("begin", "开始", "begin class = 开始上课。", "Let’s begin."),
    ]),
]


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_width(cell, width_dxa):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.find(qn("w:tcW"))
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:w"), str(width_dxa))
    tc_w.set(qn("w:type"), "dxa")


def set_table_geometry(table, widths_dxa, indent=120):
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    table.autofit = False
    tbl_pr = table._tbl.tblPr
    tbl_w = tbl_pr.first_child_found_in("w:tblW")
    if tbl_w is None:
        tbl_w = OxmlElement("w:tblW")
        tbl_pr.append(tbl_w)
    tbl_w.set(qn("w:w"), str(sum(widths_dxa)))
    tbl_w.set(qn("w:type"), "dxa")
    tbl_ind = tbl_pr.first_child_found_in("w:tblInd")
    if tbl_ind is None:
        tbl_ind = OxmlElement("w:tblInd")
        tbl_pr.append(tbl_ind)
    tbl_ind.set(qn("w:w"), str(indent))
    tbl_ind.set(qn("w:type"), "dxa")
    tbl_layout = tbl_pr.first_child_found_in("w:tblLayout")
    if tbl_layout is None:
        tbl_layout = OxmlElement("w:tblLayout")
        tbl_pr.append(tbl_layout)
    tbl_layout.set(qn("w:type"), "fixed")
    grid = table._tbl.tblGrid
    for grid_col, width in zip(grid.gridCol_lst, widths_dxa):
        grid_col.set(qn("w:w"), str(width))
    for row in table.rows:
        for cell, width in zip(row.cells, widths_dxa):
            set_cell_width(cell, width)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER


def set_cell_margins(cell, top=70, start=110, bottom=70, end=110):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for m, v in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{m}"))
        if node is None:
            node = OxmlElement(f"w:{m}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(v))
        node.set(qn("w:type"), "dxa")


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def set_keep_with_next(paragraph):
    p_pr = paragraph._p.get_or_add_pPr()
    keep = OxmlElement("w:keepNext")
    p_pr.append(keep)


def add_bottom_rule(paragraph, color="7F7F7F", size="8"):
    """Create a single Word-native writing line instead of underscore text."""
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = p_pr.find(qn("w:pBdr"))
    if p_bdr is None:
        p_bdr = OxmlElement("w:pBdr")
        p_pr.append(p_bdr)
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), size)
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), color)
    p_bdr.append(bottom)


def set_font(run, size=10.5, bold=False, color=DARK, name="Arial"):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:ascii"), name)
    run._element.rPr.rFonts.set(qn("w:hAnsi"), name)
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Hiragino Sans GB")
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.color.rgb = RGBColor.from_string(color)


def write_cell(cell, text, *, size=10, bold=False, color=DARK, align=WD_ALIGN_PARAGRAPH.LEFT):
    cell.text = ""
    p = cell.paragraphs[0]
    p.alignment = align
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.line_spacing = 1.05
    r = p.add_run(text)
    set_font(r, size=size, bold=bold, color=color)
    set_cell_margins(cell)
    return p


def base_doc():
    doc = Document()
    sec = doc.sections[0]
    sec.page_width = Cm(21)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(1.35)
    sec.bottom_margin = Cm(1.3)
    sec.left_margin = Cm(1.35)
    sec.right_margin = Cm(1.35)
    sec.header_distance = Cm(0.7)
    sec.footer_distance = Cm(0.7)
    normal = doc.styles["Normal"]
    normal.font.name = "Arial"
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Hiragino Sans GB")
    normal.font.size = Pt(10.5)
    pf = normal.paragraph_format
    pf.space_after = Pt(4)
    pf.line_spacing = 1.15
    # Footer is deliberately minimal for a child worksheet.
    p = sec.footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run("英语单词学习与默写  ·  Unit 1–4")
    set_font(r, 8.5, color="808080")
    return doc


def add_title(doc, title, subtitle):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(2)
    r = p.add_run(title)
    set_font(r, 18, bold=True, color=BLUE, name="Hiragino Sans GB")
    p2 = doc.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p2.paragraph_format.space_after = Pt(10)
    r2 = p2.add_run(subtitle)
    set_font(r2, 9.5, color="666666", name="Hiragino Sans GB")


def add_section_bar(doc, title, note=""):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(4)
    set_keep_with_next(p)
    r = p.add_run(title)
    set_font(r, 12.5, bold=True, color=BLUE, name="Hiragino Sans GB")
    if note:
        r2 = p.add_run("  " + note)
        set_font(r2, 9, color="666666", name="Hiragino Sans GB")


def add_study_unit(doc, unit_name, items):
    add_section_bar(doc, unit_name, f"本单元 {len(items)} 个词/短语")
    table = doc.add_table(rows=1, cols=4)
    table.style = "Table Grid"
    headers = ["英文", "中文", "记忆钥匙", "读一读"]
    widths = [1450, 1500, 3600, 2810]
    for cell, header in zip(table.rows[0].cells, headers):
        write_cell(cell, header, size=9.5, bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
        set_cell_shading(cell, LIGHT_BLUE)
    set_repeat_table_header(table.rows[0])
    for en, zh, tip, example in items:
        cells = table.add_row().cells
        write_cell(cells[0], en, size=9.5, bold=True, color="203864", align=WD_ALIGN_PARAGRAPH.CENTER)
        write_cell(cells[1], zh, size=9.2, align=WD_ALIGN_PARAGRAPH.CENTER)
        write_cell(cells[2], tip, size=9.0)
        write_cell(cells[3], example, size=8.8, color="555555")
    set_table_geometry(table, widths)
    doc.add_paragraph().paragraph_format.space_after = Pt(1)


def build_study_guide():
    doc = base_doc()
    add_title(doc, "Unit 1–4 英语单词记忆学习单", "测试范围：49 个单词/短语 · 先读、再遮住中文说英文、最后默写")
    # A deliberately small routine card, then vocabulary reference tables.
    tip = doc.add_table(rows=1, cols=1)
    tip.style = "Table Grid"
    cell = tip.cell(0, 0)
    write_cell(cell, "每天 15 分钟：① 大声读英文和中文  ② 看中文说英文  ③ 遮住答案写一遍  ④ 把错词圈出来，睡前再读一次", size=10, bold=True, color="7A5A00")
    set_cell_shading(cell, PALE_YELLOW)
    set_table_geometry(tip, [9360])
    for unit_name, items in UNITS:
        add_study_unit(doc, unit_name, items)
    add_section_bar(doc, "数字特别记忆", "13–19 和整十最容易混")
    table = doc.add_table(rows=1, cols=2)
    table.style = "Table Grid"
    for cell, text in zip(table.rows[0].cells, ["规律", "要特别注意"]):
        write_cell(cell, text, size=9.5, bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
        set_cell_shading(cell, LIGHT_BLUE)
    rows = [
        ("13–19：大多以 -teen 结尾", "thirteen / fifteen / eighteen / nineteen 的词形要单独多写一遍。"),
        ("30、40、50：以 -ty 结尾", "thirty（不是 threety）、forty（four 去 u）、fifty（不是 fivety）。"),
        ("小诀窍", "看到 -teen 想“十几”；看到 -ty 想“几十”。先分清，再拼写。"),
    ]
    for a, b in rows:
        cells = table.add_row().cells
        write_cell(cells[0], a, size=9.2, bold=True, color="203864")
        write_cell(cells[1], b, size=9.2)
    set_table_geometry(table, [2800, 6560])
    doc.save(OUT / "Unit1-4_单词记忆学习单.docx")


def add_quiz_header(doc, unit_name, total):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(3)
    r = p.add_run("Unit 1–4 英语单词默写卷")
    set_font(r, 17, bold=True, color=BLUE, name="Hiragino Sans GB")
    p2 = doc.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p2.paragraph_format.space_after = Pt(8)
    r2 = p2.add_run(f"{unit_name}  ·  中文 → 英文  ·  共 {total} 题")
    set_font(r2, 10.5, bold=True, color="555555", name="Hiragino Sans GB")
    meta = doc.add_table(rows=1, cols=3)
    meta.style = "Table Grid"
    for cell, text in zip(meta.rows[0].cells, ["姓名：________________", "日期：________________", f"得分：______ / {total}"]):
        write_cell(cell, text, size=10, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER)
        set_cell_shading(cell, LIGHT_GRAY)
    set_table_geometry(meta, [3300, 3300, 2760])
    instr = doc.add_paragraph()
    instr.paragraph_format.space_before = Pt(8)
    instr.paragraph_format.space_after = Pt(5)
    r3 = instr.add_run("要求：请根据中文提示，写出正确的英文单词或短语；字母要清楚，短语中的空格不能漏。")
    set_font(r3, 9.5, color="666666", name="Hiragino Sans GB")


def add_quiz_unit(doc, unit_name, items):
    add_quiz_header(doc, unit_name, len(items))
    table = doc.add_table(rows=1, cols=3)
    table.style = "Table Grid"
    headers = ["序号", "中文提示", "默写英文（请写在横线上）"]
    widths = [820, 2850, 5690]
    for cell, text in zip(table.rows[0].cells, headers):
        write_cell(cell, text, size=9.8, bold=True, color=BLUE, align=WD_ALIGN_PARAGRAPH.CENTER)
        set_cell_shading(cell, LIGHT_BLUE)
    set_repeat_table_header(table.rows[0])
    for idx, (en, zh, tip, example) in enumerate(items, 1):
        cells = table.add_row().cells
        write_cell(cells[0], str(idx), size=10, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER)
        write_cell(cells[1], zh, size=10, align=WD_ALIGN_PARAGRAPH.CENTER)
        answer_p = write_cell(cells[2], " ", size=11, color="555555")
        answer_p.paragraph_format.space_before = Pt(3)
        answer_p.paragraph_format.space_after = Pt(4)
        add_bottom_rule(answer_p)
        # Make handwriting rows comfortable without fixed row heights.
        for cell in cells:
            set_cell_margins(cell, top=85, bottom=85, start=110, end=110)
    set_table_geometry(table, widths)
    end = doc.add_paragraph()
    end.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    end.paragraph_format.space_before = Pt(6)
    r = end.add_run("本单元完成！请把不会的词圈出来，再写一遍。")
    set_font(r, 9, color="808080", name="Hiragino Sans GB")


def build_quiz():
    doc = base_doc()
    for n, (unit_name, items) in enumerate(UNITS):
        if n:
            doc.add_page_break()
        add_quiz_unit(doc, unit_name, items)
    doc.save(OUT / "Unit1-4_英语单词默写卷.docx")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    build_study_guide()
    build_quiz()
    print("Created:")
    for path in sorted(OUT.glob("*.docx")):
        print(path)
