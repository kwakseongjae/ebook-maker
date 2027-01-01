"""python3 check-book.py 책.pdf --folder 책폴더 [--for kmong|latpeed|jakkawa]"""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
import zlib


def read(path):
    return path.read_text(encoding="utf-8-sig")


def flat(text):
    return "".join(text.split())


def poppler(name, *args):
    if not shutil.which(name):
        print(f"[건너뜀] {name}이 없어 해당 PDF 점검을 생략합니다.")
        return None
    proc = subprocess.run([name, *args], capture_output=True)
    if proc.returncode:
        report(False, name + " 실행 오류 " + proc.stderr.decode(errors="replace").strip())
        return None
    return proc.stdout.decode("utf-8", errors="replace")


def report(ok, label):
    print("[통과]" if ok else "[불일치]", label)
    if not ok:
        errors.append(label)


def markers(label, text):
    hits = re.findall(r"\[\?|TODO|\[\[|확인\s*필요", text)
    if hits:
        report(False, f"{label}에 남은 표시 {' '.join(hits)}")


def prompts(text):
    fence, body = None, []
    for line in text.splitlines():
        token = line.strip()
        if fence:
            if token == fence:
                if prompt:
                    yield "\n".join(body).strip()
                fence = None
            else:
                body.append(line)
        elif token.startswith(('```', ':::')):
            fence, body = token[:3], []
            prompt = bool(re.match(r":::\s*prompt\b", token))
    if fence:
        report(False, "닫히지 않은 코드나 상자가 있습니다.")


def check_sources(folder, book):
    trial = folder / "tried.json"
    records = json.loads(read(trial)) if trial.exists() else {}
    if isinstance(records, list):
        grouped = {}
        for entry in records:
            if not isinstance(entry, dict):
                continue
            text = entry.get("text", entry.get("prompt", "")).strip()
            if entry.get("date") and entry.get("result"):
                grouped.setdefault(text, []).append(entry)
        records = grouped
    if not isinstance(records, dict):
        raise ValueError("tried.json은 전송 기록 배열이나 본문별 기록 객체로 작성합니다.")
    before = len(errors)
    markers("book.json", json.dumps(book, ensure_ascii=False))
    total = 0
    for chapter in book["chapters"]:
        path = folder / chapter["file"]
        if not path.exists():
            path = folder / "chapters" / chapter["file"]
        source = read(path)
        markers(path.name, source)
        first = source.lstrip().split("\n", 1)[0]
        if first.startswith("# ") and flat(first[2:]) != flat(chapter["title"]):
            report(False, path.name + "의 첫 제목과 차례가 다릅니다.")
        for i, body in enumerate(prompts(source), 1):
            total += 1
            attempts = records.get(body, [])
            unique = set()
            if isinstance(attempts, list):
                for item in attempts:
                    if isinstance(item, dict) and item.get("date") and item.get("result"):
                        unique.add((str(item["date"]), str(item["result"])))
                    elif isinstance(item, str) and item.strip():
                        unique.add(item.strip())
            count = len(unique)
            report(bool(body) and count >= 2, f"{path.name} 따라 쓰기 {i}번 전송 기록 {count}건")
    if len(errors) == before:
        print(f"[통과] 원고와 메타데이터에 남은 표시가 없습니다. 따라 쓰기는 {total}개입니다.")


def text_pages(pdf):
    data = poppler("pdftotext", "-layout", "-enc", "UTF-8", pdf, "-")
    if data is None:
        return []
    pages = data.rstrip("\n").split("\f")
    if pages[-1] == "":
        pages.pop()
    for i, page in enumerate(pages, 1):
        lines = page.strip().splitlines()
        if lines and lines[-1].strip() == str(i):
            lines.pop()
        pages[i-1] = "\n".join(lines)
    return pages


def contents(pages, book):
    names = [flat(c["title"]) for c in book["chapters"]]
    normalized = list(map(flat, pages))
    pos = 2
    starts = []
    for title in names:
        found = next((i for i in range(pos, len(pages)) if normalized[i].startswith(title)), None)
        if found is None:
            report(False, "본문에서 장 제목을 찾지 못했습니다. " + title)
            return None
        starts.append(found)
        pos = found + 1
    toc = "".join(normalized[1:starts[0]])
    expected = "차례" + "".join(t + str(i+1) for t, i in zip(names, starts))
    report(toc == expected, f"차례와 본문 제목 및 시작 쪽 {[i+1 for i in starts]}")
    if toc != expected:
        print("기대값", expected, "\n추출값", toc)
    return starts[0]


def coverage(pdf, first, last):
    xml = poppler("pdftotext", "-bbox-layout", "-enc", "UTF-8", pdf, "-")
    if not xml:
        return None
    used = height = 0
    for index, page in enumerate(ET.fromstring(xml).findall(".//{*}page")):
        if not first <= index < last:
            continue
        h = float(page.get("height"))
        height += h
        intervals = []
        for line in page.findall(".//{*}line"):
            lo, hi = float(line.get("yMin")), float(line.get("yMax"))
            if lo > h * .93 and flat("".join(line.itertext())) == str(index+1):
                continue
            intervals.append((lo, min(hi, h)))
        end = 0
        for lo, hi in sorted(intervals):
            used += max(0, hi - max(lo, end))
            end = max(hi, end)
    if height:
        share = 100 * (1 - used/height)
        print(f"본문 글자 줄 높이 합계 {used:.2f}/{height:.2f}pt, 그림·여백 추정 {share:.2f}%")
        return share
    return None


def chrome_size(pdf, first, last):
    # Weight Chrome text runs by glyph count.
    raw = pdf.read_bytes()
    sizes = Counter()
    pages = re.findall(rb"/Type\s*/Page\b(.*?)endobj", raw, re.S)
    offsets = {m[1]: m.end() for m in re.finditer(rb"^(\d+) 0 obj", raw, re.M)}
    stream = re.compile(rb"\s*<<(.*?)>>\s*stream\r?\n(.*?)\r?\n?endstream", re.S)
    for page in pages[first:last]:
        ref = re.search(rb"/Contents\s+(\d+) 0 R", page)
        if not ref:
            continue
        obj = stream.match(raw, offsets.get(ref[1], 0))
        if not obj:
            continue
        try:
            data = zlib.decompress(obj[2]) if b"FlateDecode" in obj[1] else obj[2]
        except zlib.error:
            continue
        stack, scale, size = [], 1, 0
        for line in data.splitlines():
            parts = line.split()
            if line == b"q":
                stack.append(scale)
            elif line == b"Q" and stack:
                scale = stack.pop()
            elif len(parts) == 7 and parts[-1] == b"cm":
                scale *= abs(float(parts[3]))
            elif len(parts) == 3 and parts[-1] == b"Tf":
                size = round(float(parts[1])*scale, 2)
            elif size and line.endswith((b"Tj", b"TJ")):
                sizes[size] += sum(len(s) for s in re.findall(rb"<([0-9A-Fa-f]+)>", line))
    return sizes.most_common(1)[0][0] if sizes else None


def platform(name, count, pt, share, mb, price):
    path = Path(__file__).resolve().parents[1] / "references/platforms.md"
    rules = json.loads(read(path).split("```json", 1)[1].split("```", 1)[0])[name]
    for key, label, value, op in [
        ("minPages", "표지·차례 제외 쪽수", count, ">="),
        ("minPt", "주요 본문 크기 추정(pt)", pt, ">="),
        ("nonTextBelowPct", "그림·여백 추정(%)", share, "<"),
        ("maxMB", "PDF 용량(MB)", mb, "<="),
        ("minWon", "판매가(원)", price, ">="),
    ]:
        limit = rules.get(key)
        if limit is None:
            print(f"[기준 미제공] {name} {label}")
        elif value is None:
            print(f"[확인 불가] {name} {label} {op} {limit}")
        else:
            ok = {">=": value >= limit, "<": value < limit, "<=": value <= limit}[op]
            report(ok, f"{name} {label} {value:g} {op} {limit}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--folder", type=Path, required=True)
    parser.add_argument("--for", dest="site", choices=["kmong", "latpeed", "jakkawa"])
    args = parser.parse_args()
    pdf = args.pdf.resolve()
    book = json.loads(read(args.folder / "book.json"))
    check_sources(args.folder, book)
    size = pdf.stat().st_size
    print(f"용량 {size:,}바이트 ({size/1e6:.6f} MB)")
    info = poppler("pdfinfo", pdf)
    match = re.search(r"^Pages:\s*(\d+)", info or "", re.M)
    if match:
        print("전체", match[1] + "쪽")
    fonts = poppler("pdffonts", pdf)
    if fonts is not None:
        rows = [s.split() for s in fonts.splitlines()[2:] if s.strip()]
        missing = [r[0] for r in rows if r[-5] != "yes"]
        report(bool(rows) and not missing, f"글꼴 {len(rows)}개, 미포함 {missing}")
    pages = text_pages(pdf)
    count = pt = share = None
    if pages:
        if not match:
            print(f"텍스트 기준 전체 {len(pages)}쪽")
        before = len(errors)
        for i, page in enumerate(pages, 1):
            markers(f"{i}쪽", page)
        if before == len(errors):
            print("[통과] PDF에 남은 표시가 없습니다.")
        first = contents(pages, book)
        end = next((i for i in reversed(range(len(pages))) if flat(pages[i]).startswith("판권")), len(pages))
        colophon = flat("".join(pages[end:]))
        ai = flat(book.get("ai", ""))
        report(bool(ai) and "AI사용안내" + ai in colophon, "판권의 AI 사용 안내")
        if first is not None:
            count = len(pages) - first
            thin = [i+1 for i in range(first, end) if len(flat(pages[i])) < 50]
            print("본문 50자 미만 쪽", thin or "없음")
            share = coverage(pdf, first, end)
            if args.site:
                pt = chrome_size(pdf, first, end)
    if args.site:
        platform(args.site, count, pt, share, size/1e6, book.get("price"))


errors = []
if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, ET.ParseError) as exc:
        raise SystemExit(f"점검을 마치지 못했습니다. {exc}")
    raise SystemExit(int(bool(errors)))
