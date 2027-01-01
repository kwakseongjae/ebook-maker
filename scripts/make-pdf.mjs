import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';

function fail(message) { throw Error(message); }
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  sheet: { type: 'string', default: 'phone' }, out: { type: 'string' }
}});
if (+process.versions.node.split('.')[0] < 20 || positionals.length !== 1 ||
    !['phone', 'a4'].includes(values.sheet))
  fail('Node 20 이상에서 node make-pdf.mjs <책 폴더> [--sheet phone|a4] [--out 파일]로 실행합니다.');
const root = fs.realpathSync(positionals[0]);
const output = path.resolve(values.out || path.join(root, values.sheet + '.pdf'));
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const book = JSON.parse(read(path.join(root, 'book.json')));
if (!book.title || !book.chapters?.length || !book.ai?.trim() || !book.rights?.trim())
  fail('book.json의 title, chapters, ai, rights를 채워야 합니다.');

function chrome() {
  const env = process.env;
  if (env.CHROME) return env.CHROME;
  const mac = 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const win = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
    .map(dir => path.join(dir, 'Google/Chrome/Application/chrome.exe'));
  const candidates = ['/' + mac, path.join(env.HOME || '', mac), ...win,
    '/opt/google/chrome/chrome', '/snap/bin/chromium',
    ...(env.PATH || '').split(path.delimiter).filter(Boolean).flatMap(dir =>
      ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome.exe']
        .map(name => path.join(dir, name)))];
  return candidates.find(file => fs.existsSync(file)) || fail('CHROME에 Chrome 실행 파일 경로를 지정합니다.');
}

function local(file, dir) {
  for (const base of [root, dir]) {
    const p = path.resolve(base, file);
    if (!fs.existsSync(p)) continue;
    const real = fs.realpathSync(p);
    if (path.relative(root, real).startsWith('..') || path.isAbsolute(path.relative(root, real))) break;
    return real;
  }
  fail('책 폴더에서 파일을 찾지 못했습니다. ' + file);
}
const esc = (s = '') => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function inline(text) {
  return esc(text).replace(/`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(((?:https?:\/\/|mailto:|#)[^\s)]+)\)/g,
    (_, code, bold, label, url) => code ? '<code>'+code+'</code>' :
      bold ? '<strong>'+bold+'</strong>' : '<a href="'+url+'">'+label+'</a>');
}
const image = (file, dir) => '<img src="' + esc(pathToFileURL(local(file, dir)).href) + '">';
const start = /^(?:#{1,6} |:::|```|!\[|> |[-*+] |\d+\. |\|)/;
function markdown(source, dir, title) {
  const lines = source.trim().split('\n');
  if (lines[0].replace(/^#\s+/, '').trim() === title && lines[0].startsWith('# ')) lines.shift();
  let html = '', i = 0;
  while (i < lines.length) {
    const line = lines[i++].trim();
    if (!line) continue;
    let m;
    if (line.startsWith('```') || line.startsWith(':::')) {
      const fence = line.slice(0, 3), block = [];
      while (i < lines.length && lines[i].trim() !== fence) block.push(lines[i++]);
      if (i++ === lines.length) fail('닫는 표시가 없습니다. ' + line);
      const body = block.join('\n');
      if (fence === '```') html += '<pre>'+esc(body)+'</pre>';
      else {
        const [, kind, label] = line.match(/^:::\s*(prompt|note)\b\s*(.*)$/) || fail('알 수 없는 상자입니다. '+line);
        html += '<aside class="'+kind+'"><strong>'+esc(label || (kind === 'prompt' ? '따라 쓰기' : '참고'))+
          '</strong><div>'+(kind === 'prompt' ? esc(body) : inline(body))+'</div></aside>';
      }
    } else if ((m = line.match(/^(#{1,6}) (.*)$/))) {
      const tag = 'h'+m[1].length;
      html += '<'+tag+'>'+inline(m[2])+'</'+tag+'>';
    } else if ((m = line.match(/^!\[(.*?)\]\((.+?)\)$/))) {
      html += '<figure>'+image(m[2], dir)+'<figcaption>'+esc(m[1])+'</figcaption></figure>';
    } else if (/^([-*+]|\d+\.) /.test(line)) {
      const ordered = /^\d/.test(line), tag = ordered ? 'ol' : 'ul';
      const pattern = ordered ? /^\d+\. / : /^[-*+] /;
      html += ordered ? '<ol start="'+parseInt(line)+'">' : '<ul>';
      i--;
      while (i < lines.length && pattern.test(lines[i].trim()))
        html += '<li>'+inline(lines[i++].trim().replace(pattern, ''))+'</li>';
      html += '</'+tag+'>';
    } else if (line.startsWith('|') && /^\s*\|\s*:?-+/.test(lines[i])) {
      const row = (s, t) => '<tr>'+s.trim().slice(1).replace(/\|$/, '').split('|')
        .map(c => '<'+t+'>'+inline(c.trim())+'</'+t+'>').join('')+'</tr>';
      html += '<table><thead>'+row(line, 'th')+'</thead><tbody>';
      i++;
      while (i < lines.length && lines[i].trim().startsWith('|')) html += row(lines[i++], 'td');
      html += '</tbody></table>';
    } else {
      const quote = line.startsWith('> '), tag = quote ? 'blockquote' : 'p';
      const parts = [line.replace(/^> /, '')];
      while (i < lines.length && lines[i].trim() &&
        (quote ? lines[i].startsWith('> ') : !start.test(lines[i].trim())))
        parts.push(lines[i++].trim().replace(/^> /, ''));
      html += '<'+tag+'>'+inline(parts.join(' '))+'</'+tag+'>';
    }
  }
  return html;
}

const a4 = values.sheet === 'a4';
const [w,h,x,y] = a4 ? [794,1123,88,86] : [484,710,34,46];
const height = h - 2*y;
const fonts = ['Regular','Bold'].map((name,i) => `
@font-face{font-family:Pretendard;font-weight:${i?700:400};src:local("Pretendard ${name}"),
local("Pretendard-${name}"),url("https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/packages/pretendard/dist/public/static/alternative/Pretendard-${name}.ttf")}`).join('');
const css = fonts + `
@page{size:${w}px ${h}px;margin:${y}px ${x}px;@bottom-right{content:counter(page);font:13px Pretendard}}
@page:first{margin:0;@bottom-right{content:none}}
body{margin:0;color:#242420;font:${a4?'17.4px/27.8px':'18.6px/29.8px'} Pretendard,sans-serif;
word-break:keep-all;overflow-wrap:anywhere;print-color-adjust:exact;-webkit-print-color-adjust:exact}
header{height:${h-2}px;display:flex;flex-direction:column;justify-content:center;
padding:10%;box-sizing:border-box;background:#183f36;color:#fff8e7;border-top:14px solid #eaa95d}
header h1{font-size:${w*.09}px;margin:.4em 0}header b{margin-top:3em;color:#ffcb87}
header.art{padding:0;border:0}header img{height:100%;max-height:none}
nav,section,footer{break-before:page;width:${w-2*x}px}
h1,h2,h3,h4,h5,h6{line-height:1.28;break-after:avoid;margin:0 0 .65em}
h1{font-size:1.78em}h2{font-size:1.28em;margin-top:1em}
p,ol,ul,figure,aside,blockquote,pre,table{margin:0 0 .9em}
a{color:#156453}nav a{display:flex;align-items:flex-end;justify-content:space-between;text-decoration:none;
border-bottom:1px solid #deded5;padding:8px 0}nav b{flex:0 0 4ch;text-align:right}
aside,pre,blockquote,figure,tr,nav a{break-inside:avoid}
aside,pre,blockquote{background:#f6f1e5;border-left:4px solid #cc8135;padding:14px 18px}
.prompt{background:#eaf4ed;border-color:#24624d}.prompt strong{color:#205841}
aside div,pre{white-space:pre-wrap}code,pre{font-family:Pretendard,monospace;word-break:break-all}
img{display:block;width:100%;max-height:${height-96}px;object-fit:contain}
figcaption{font-size:.85em;text-align:center;color:#555}
table{width:100%;border-collapse:collapse}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:left}
th{background:#edf3ee}footer{white-space:pre-line}`;
const chapters = book.chapters.map(({file,title}, i) => {
  if (!title?.trim()) fail('장 제목이 없습니다. '+file);
  const p = local(file, path.join(root,'chapters'));
  return `<section><h1 id="c${i+1}">${esc(title)}</h1>${markdown(read(p),path.dirname(p),title)}</section>`;
}).join('');
const cover = book.cover ? '<header class="art">'+image(book.cover,path.join(root,'pictures'))+'</header>' :
  `<header>${esc(book.edition)}<h1>${esc(book.title)}</h1>${esc(book.subtitle)}<b>${esc(book.author)}</b></header>`;
function documentHTML(numbers) {
  const toc = book.chapters.map(({title},i) =>
    `<a href="#c${i+1}"><span>${esc(title)}</span><b>${numbers[i] || 0}</b></a>`).join('');
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${esc(book.title)}</title>
<style>${css}</style><body>${cover}<nav><h1>차례</h1>${toc}</nav>${chapters}
<footer><h1>판권</h1>${[book.title,book.author,book.edition,book.contact].filter(Boolean).map(esc).join('\n')}
<h2>저작권 안내</h2>${esc(book.rights)}
<h2>AI 사용 안내</h2>${esc(book.ai)}</footer>
<script>
onload=async()=>{
  document.body.offsetHeight;
  await document.fonts.ready;
  const bad=[...document.images].some(img=>!img.naturalWidth) ||
    [...document.querySelectorAll('aside,pre,blockquote,figure')].some(el=>el.offsetHeight>${height-2});
  if(bad || [...document.fonts].some(f=>f.status==='error'))
    document.body.innerHTML='<p>Print failed</p>';
};
</script></body></html>`;
}

// Chrome stores internal links as named PDF destinations.
function destinations(pdf, count) {
  const raw = fs.readFileSync(pdf).toString('latin1');
  const objects = new Map();
  for (const m of raw.matchAll(/^(\d+) 0 obj\s*<<(.*?)>>/gms))
    if (/\/Type\s*\/Pages?\b/.test(m[2])) objects.set(m[1],m[2]);
  const pages = new Map();
  function visit(id) {
    const kids = objects.get(id)?.match(/\/Kids\s*\[([^\]]*)\]/);
    if (kids) for (const ref of kids[1].matchAll(/(\d+) 0 R/g)) visit(ref[1]);
    else pages.set(id,pages.size+1);
  }
  const tree = [...objects].find(([,s]) => /\/Type\s*\/Pages\b/.test(s) && !s.includes('/Parent '));
  if (tree) visit(tree[0]);
  const refs = new Map([...raw.matchAll(/\/c(\d+)\s*\[\s*(\d+) 0 R\s*\/XYZ/g)]
    .map(m => [+m[1],pages.get(m[2])]));
  return Array.from({length:count}, (_,i) => refs.get(i+1) ||
    fail('장 위치를 읽지 못했습니다. 글꼴 연결, 그림, 한 쪽보다 긴 상자와 Chrome 버전을 확인합니다.'));
}

const binary = chrome();
const tmp = fs.mkdtempSync(path.join(root,'.print-'));
try {
  const html = path.join(tmp,'book.html'), pdf = path.join(tmp,'book.pdf');
  function print(numbers) {
    fs.writeFileSync(html,documentHTML(numbers));
    if (fs.existsSync(pdf)) fs.unlinkSync(pdf);
    const result = spawnSync(binary,['--headless=new','--no-pdf-header-footer','--disable-extensions',
      '--user-data-dir='+path.join(tmp,'profile'),'--print-to-pdf='+pdf,pathToFileURL(html).href],
      {encoding:'utf8',timeout:180000});
    if (result.error || result.status !== 0 || !fs.existsSync(pdf))
      fail('Chrome 인쇄에 실패했습니다. '+(result.error || result.signal || result.status)+' '+result.stderr);
    return destinations(pdf,book.chapters.length);
  }
  const numbers = print([]);
  if (String(print(numbers)) !== String(numbers)) fail('두 인쇄의 장 위치가 다릅니다. 다시 실행합니다.');
  fs.copyFileSync(pdf,output);
  console.log(output, numbers);
} finally {
  fs.rmSync(tmp,{recursive:true,maxRetries:4});
}
