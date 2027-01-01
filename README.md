# ebook-maker

겪은 일을 전자책 한 권으로 만드는 Claude Code 스킬입니다.
434쪽짜리 책 한 권을 23시간 만에 만들어 판매를 시작한 순서를 그대로 묶었습니다.

## 설치
```bash
git clone https://github.com/kwakseongjae/ebook-maker ~/.claude/skills/ebook-maker
```
Claude Code를 새로 열고 이렇게 말하세요.
> 내 이야기로 전자책 만들고 싶어

## 들어 있는 것
| 파일 | 하는 일 |
|---|---|
| `SKILL.md` | 이야기 모으기부터 판매처 고르기까지의 순서 |
| `scripts/make-pdf.mjs` | 마크다운 원고를 PDF로. 휴대폰 판과 A4 판 |
| `scripts/check-book.py` | 쪽수, 글꼴, 그림의 몫, 남은 표시, 판매처 기준 점검 |
| `references/platforms.md` | 래피드, 크몽, 작가와, 위키독스의 규정(2027-01-01 확인) |
| `example/` | 세 장짜리 시험 책 |

Node 20 이상, Python 3, Chrome이 필요합니다. npm이나 pip로 설치할 것은 없습니다.
PDF 점검을 모두 돌리려면 poppler가 있어야 합니다(`brew install poppler`). Pretendard 글꼴이 컴퓨터에 없으면 PDF를 만들 때 인터넷에서 받아 옵니다.

```bash
cd ~/.claude/skills/ebook-maker
node scripts/make-pdf.mjs example --sheet phone --out example.pdf
python3 scripts/check-book.py example.pdf --folder example
```

## 하지 않는 것
- 겪지 않은 일을 겪은 것처럼 쓰지 않습니다.
- 판매처에 대신 가입하거나 올리지 않습니다. 파일과 글만 준비합니다.

[MIT](LICENSE)
