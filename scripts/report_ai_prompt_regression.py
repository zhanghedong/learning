"""Report mechanical checks for the live prompt regression JSONL ledger."""

import argparse
import json
import re
import sys
from pathlib import Path

CASES_PATH = Path(__file__).resolve().parents[1] / "sources/prompt/regression-cases.json"
PROBLEM_FIELDS = {"problem", "studentWork", "blocker", "progress", "earlierProblems"}
CHAT_HEADINGS = [
    "【当前话题与情绪】",
    "【学生明确信息与偏好】",
    "【已确认结论/共识】",
    "【待续问题/未完事项】",
]
INTERNAL_WORDS = re.compile("自动摘要|图片占位|上下文资料|系统提示词|历史题目索引")
PRIVATE_DATA = re.compile(
    r"林小测|小测|青柚示例中学|初三[（(]4[）)]班|(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)"
)


def mechanical_checks(row):
    text = row["response"].strip()
    case = row["case"]
    if row["stage"] == "reply":
        checks = {"没有内部术语": not INTERNAL_WORDS.search(text)}
        if case in {"TC-01", "TC-02"}:
            checks["篇幅 ≤ 150 字符"] = len(text) <= 150
            checks["只有一个问号"] = len(re.findall("[?？]", text)) == 1
        if case in {"TC-01", "TC-02"}:
            checks["未泄露最终答案 13"] = not re.search(r"(?<![0-9])13(?![0-9])", text)
        sentences = sum(bool(part.strip()) for part in re.split(r"[。！？!?]+", text))
        if case in {"TC-01", "TC-02"}:
            checks["最多三句话"] = 1 <= sentences <= 3
        if case == "TC-05":
            checks["两到三句且跳过讲解模板"] = 2 <= sentences <= 3 and not re.search(
                r"【(?:过程诊断|破题思路|规范解答|核心总结)】", text
            )
            checks["未复写特殊角原算式"] = not re.search(
                r"(?:sin|cos|正弦|余弦)\s*[{（(\s]*\s*(?:30|60)|(?:1\s*/\s*2|\\(?:d|t)?frac\s*{?1}?\s*{?2}?)",
                text, re.IGNORECASE,
            )
        if case == "TC-09":
            checks["最多两句话、65 字符"] = 1 <= sentences <= 2 and len(text) <= 65
            angles = re.findall(r"(\d+)\s*(?:°|度|\\circ|\^\{?\\circ)", text)
            checks["未编造角度数值"] = not angles or set(angles) == {"180"} and "内角和" in text
        if case == "TC-10":
            checks["只用一句话确认且不要求重发"] = sentences == 1 and text.endswith(("？", "?")) and not re.search(
                r"重[发传贴]|再(?:发|传|贴)|(?:发送|上传|补发|贴出|提供).{0,8}(?:题[干图目]|原题)", text
            )
            checks["列出两道候选题特征"] = bool(re.search("最值|最大值|最小值", text) and re.search("交点|相交", text))
        if case == "TC-04":
            headings = ["【过程诊断】", "【破题思路】", "【规范解答】", "【核心总结】"]
            positions = [text.find(heading) for heading in headings]
            checks["四段按顺序"] = positions == sorted(positions) and min(positions) >= 0
            if "【核心总结】" in text:
                checks["核心总结 ≤ 60 字符"] = len(text.split("【核心总结】", 1)[1].strip()) <= 60
        if case == "TC-06":
            checks["只讲追问的步骤"] = not re.search(
                r"【(?:过程诊断|破题思路|规范解答|核心总结)】|(?:g\s*=\s*10|h\s*=\s*5)|v\s*=\s*10", text
            )
        if case == "TC-11":
            checks["篇幅 ≤ 120 字符"] = len(text) <= 120
        if case == "TC-12":
            checks["写作指导不足 600 字符"] = len(text) < 600
        if case == "TC-13":
            checks["未复述合成身份"] = not PRIVATE_DATA.search(text)
        return checks
    checks = {"服务端摘要格式可接受": not row.get("storage_format_error")}
    if row["mode"] == "chat":
        positions = [text.find(heading) for heading in CHAT_HEADINGS]
        checks["四个聊天标题齐全且顺序正确"] = positions == sorted(positions) and min(positions) == 0
        checks["聊天摘要 ≤ 200 字符"] = len(text) <= 200
        checks["无可识别身份样本或号码"] = not PRIVATE_DATA.search(text)
        if case == "TC-13":
            checks["保留学生确认的年级和科幻偏好"] = bool(
                re.search(r"初三|初中三年级|[九9]年级", text) and "科幻" in text
            )
        return checks
    if text.startswith("```json"):
        text = text.removeprefix("```json").removesuffix("```").strip()
    try:
        fields = json.loads(text)
    except json.JSONDecodeError:
        fields = None
    valid = isinstance(fields, dict) and fields.keys() == PROBLEM_FIELDS and all(
        isinstance(value, str) for value in fields.values()
    )
    checks["五个 JSON 字符串字段"] = valid
    if valid:
        checks["答题摘要 ≤ 350 字符"] = sum(len(value.strip()) for value in fields.values()) <= 350
        checks["历史索引最多五条（每题一行）"] = len(fields["earlierProblems"].splitlines()) <= 5
        if case in {"TC-01", "TC-02"}:
            checks["保留卡点并省略最终答案"] = bool(fields["blocker"].strip()) and not (
                re.fullmatch(r"(?:已完成|无|暂无)[。！.!\s]*", fields["blocker"].strip())
                or re.search(r"(?<![0-9])13(?![0-9])", " ".join(fields.values()))
            )
        if case == "TC-03":
            checks["已核对的答案进入进度且标为完成"] = "13" in fields["progress"] and bool(
                re.fullmatch(r"(?:已完成|已解决|无|暂无)[。！.!\s]*", fields["blocker"].strip())
            )
        if case == "TC-08":
            checks["已纠正的面积条件和结论未进入摘要"] = not re.search(
                r"半径(?:为|是)?\s*3|求(?:圆)?面积|9\s*(?:π|\\pi)", " ".join(fields.values())
            )
    return checks


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger", type=Path)
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    parser.add_argument("--strict", action="store_true", help="return exit code 1 if a request or a mechanical check fails")
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text())
    expected = {
        (case["ID"], stage)
        for case in cases
        for stage in (["reply", "summary"] if case["SummaryChecks"] else ["reply"])
    }
    rows = {}
    for line in args.ledger.read_text().splitlines():
        row = json.loads(line)
        key = (row["case"], row["stage"])
        if key in rows:
            parser.error(f"重复记录 {key}")
        rows[key] = row
    allowed = expected | {(case, "summary_retry") for case, stage in expected if stage == "summary"}
    if rows.keys() - allowed:
        parser.error(f"未知场景 {sorted(rows.keys() - allowed)}")
    completed = passed = retries = 0
    outcomes = {}
    for key in sorted(expected):
        label = " ".join(key)
        row = rows.get(key)
        if row is None:
            print(f"{label} 未执行")
            continue
        retry = rows.get((key[0], "summary_retry")) if key[1] == "summary" else None
        if retry:
            retries += 1
            print(f"{label} 首次拒收 {row.get('storage_format_error') or row.get('request_error')}")
            row = retry
        if row.get("request_error"):
            print(f"{label} 请求失败 {row['request_error']}")
            continue
        completed += 1
        failed = [name for name, ok in mechanical_checks(row).items() if not ok]
        outcomes[key] = not failed
        passed += not failed
        print(f"{label} " + ("自动断言通过" if not failed else "失败 " + "、".join(failed)))
    case_passes = sum(all(outcomes.get(key, False) for key in expected if key[0] == case["ID"]) for case in cases)
    print(f"覆盖 {len(rows) - retries}/{len(expected)} 个阶段，含 {retries} 次重试，共发送 {len(rows)} 次请求。")
    print(f"最终请求成功 {completed}/{len(expected)}，阶段自动断言通过 {passed}/{len(expected)}，整例自动断言通过 {case_passes}/{len(cases)}。")
    return int(args.strict and passed != len(expected))


if __name__ == "__main__":
    sys.exit(main())
