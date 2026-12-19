#!/usr/bin/env node
// sdl.mjs —— 音视频下载 skill 的编排脚本（独立 CLI，不依赖网页服务）
//
// 做的事：解析参数 → 找运行依赖（bin/，缺了自动 bootstrap）→ 探测代理 / 找 cookies
//        → 组装并调用 bin/yt-dlp.exe → 输出结果（人话 / --json 给 agent 解析）
//
// 用法：
//   node scripts/sdl.mjs <url> [-f mp3|wav|mp4] [-q 128|192|320]
//                         [--clip 0:10-0:40] [-o 目录]
//                         [--cookies 文件 | --cookies-from-browser chrome]
//                         [--proxy auto|direct|URL] [--json]
//   node scripts/sdl.mjs --info <url>
//   node scripts/sdl.mjs --status

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_DIR = path.resolve(__dirname, '..');
const BIN = path.join(SKILL_DIR, 'bin');
const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';

const YTDLP = path.join(BIN, 'yt-dlp' + EXE);
const FFMPEG = path.join(BIN, 'ffmpeg' + EXE);
const NODE_EXE = path.join(BIN, 'node' + EXE);
const BGUTIL_JS = path.join(BIN, 'bgutil_server', 'build', 'generate_once.js');
const PLUGINS = path.join(BIN, 'plugins');
const CACHE_DIR = path.join(SKILL_DIR, 'cache');
const DATA_DIR = path.join(SKILL_DIR, 'data');

const PROBE_PORTS = [7897, 7890, 7892, 10809, 7891, 10808, 20171];
const DOMESTIC_RE = /(bilibili\.com|b23\.tv|bili2233\.cn|music\.163\.com|163cn\.tv|douyin\.com|iesdouyin\.com|ixigua\.com|youku\.com|iqiyi\.com|y\.qq\.com|qq\.com|kugou\.com|kuwo\.cn|mgtv\.com|weibo\.(com|cn)|xiaohongshu\.com|xhslink\.com)/i;

// yt-dlp 的格式选择（优先 H.264，兼容性最好）
const VIDEO_FMT =
  'bestvideo[ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/' +
  'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best';

// ────────────────────────────── 工具函数 ──────────────────────────────

function say(...a) { console.error(...a); }
function toPosix(p) { return String(p).replace(/\\/g, '/'); }
function exists(p) { try { return fs.existsSync(p); } catch { return false; } }

const opts = {
  url: '',
  format: 'mp3',
  quality: '192',
  clip: null,
  clipRaw: '',
  out: '',
  cookies: '',
  cookiesFromBrowser: '',
  proxy: 'auto',
  info: false,
  status: false,
  json: false,
  help: false,
  more: [],
};

function usage() {
  return `用法:
  sdl <url> [选项]

选项:
  -f, --format <mp3|wav|mp4>     输出格式（默认 mp3）
  -q, --quality <128|192|320>    MP3 码率 kbps（默认 192）
      --clip <起-止>             裁剪片段，如 0:10-0:40 / 1:00-1:15 / 90-110
  -o, --out <目录>               输出目录（默认 ~/Downloads/音视频下载）
      --cookies <文件>           cookies.txt（Netscape 格式）
      --cookies-from-browser <browser[:profile]>  从浏览器读 cookies，如 chrome / edge
      --proxy <auto|direct|URL>  代理策略（默认 auto：自动探测）
      --info                     只看信息（标题/时长/可用清晰度），不下载
      --status                   环境自检（依赖/版本/cookies/代理）
  -j, --json                     输出 JSON（给 agent 解析）
  -h, --help                     显示帮助`;
}

function parseArgs(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const need = () => {
      const v = argv[++i];
      if (v === undefined) { say(`缺少参数: ${a}`); process.exit(2); }
      return v;
    };
    switch (a) {
      case '-h': case '--help': opts.help = true; break;
      case '-j': case '--json': opts.json = true; break;
      case '-f': case '--format': opts.format = need().toLowerCase(); break;
      case '-q': case '--quality': opts.quality = String(need()); break;
      case '--clip': opts.clipRaw = need(); break;
      case '-o': case '--out': opts.out = need(); break;
      case '--cookies': opts.cookies = need(); break;
      case '--cookies-from-browser': opts.cookiesFromBrowser = need(); break;
      case '--proxy': opts.proxy = need(); break;
      case '--info': opts.info = true; break;
      case '--status': opts.status = true; break;
      default:
        if (a.startsWith('-')) { say(`未知选项: ${a}`); process.exit(2); }
        if (!opts.url) opts.url = a; else opts.more.push(a);
    }
  }
}

function parseTime(s) {
  s = String(s).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(':').map(x => x.trim());
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some(p => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + parseFloat(p), 0);
}

function parseClip(s) {
  if (!s) return { start: null, end: null, label: '' };
  const i = s.indexOf('-');
  if (i < 0) return null;
  const a = s.slice(0, i).trim();
  const b = s.slice(i + 1).trim();
  const start = a === '' ? null : parseTime(a);
  const end = b === '' ? null : parseTime(b);
  if ((a !== '' && start == null) || (b !== '' && end == null)) return null;
  if (start != null && end != null && end <= start) return null;

  const fmt = (sec) => {
    const t = Math.round(sec);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    const p = (n) => String(n).padStart(2, '0');
    const txt = h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
    return txt.replace(/:/g, '：'); // Windows 文件名不能带英文冒号
  };
  let label = '';
  if (start != null && end != null) label = `${fmt(start)}-${fmt(end)}`;
  else if (start != null) label = `${fmt(start)}-end`;
  else if (end != null) label = `0：00-${fmt(end)}`;
  return { start, end, label };
}

// ────────────────────────────── 运行依赖 ──────────────────────────────

function binProblems() {
  const need = [YTDLP, FFMPEG, NODE_EXE, BGUTIL_JS, path.join(PLUGINS, 'bgutil', 'yt_dlp_plugins')];
  return need.filter(p => !exists(p));
}

function runBootstrap() {
  const script = path.join(__dirname, 'bootstrap.ps1');
  if (!IS_WIN) return { ok: false, error: '此 skill 的自动安装目前只支持 Windows，请手动准备 bin/ 目录' };
  if (!exists(script)) return { ok: false, error: `找不到 ${script}` };
  say('  [bootstrap] 运行组件不完整，正在下载（约 60–80MB，只需一次）…');
  const r = spawnSync('powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
    { encoding: 'utf8', timeout: 15 * 60 * 1000, windowsHide: true });
  const out = ((r.stdout || '') + (r.stderr || '')).trim();
  if (out) say(out);
  if (r.status !== 0) return { ok: false, error: 'bootstrap 失败（' + (r.error ? r.error.message : '退出码 ' + r.status) + '）' };
  return { ok: r.status === 0 };
}

function ensureBin() {
  let problems = binProblems();
  if (problems.length === 0) return true;
  const b = runBootstrap();
  problems = binProblems();
  if (problems.length === 0) return true;
  say('✗ 运行组件仍不完整: ' + problems.map(p => path.relative(SKILL_DIR, p)).join(', '));
  if (b.error) say('  ' + b.error);
  return false;
}

// ────────────────────────────── 代理 ──────────────────────────────

function normalizeProxy(raw) {
  if (!raw) return '';
  let s = String(raw).trim().replace(/^["']|["']$/g, '');
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  return s;
}

function readWinSystemProxy() {
  if (!IS_WIN) return '';
  try {
    const ps = "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' | " +
      'Select-Object ProxyEnable,ProxyServer | ConvertTo-Json -Compress';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { encoding: 'utf8', timeout: 15000, windowsHide: true });
    const txt = (r.stdout || '').trim();
    if (!txt) return '';
    let j;
    try { j = JSON.parse(txt); } catch { return ''; }
    if (!j || Number(j.ProxyEnable) !== 1 || !j.ProxyServer) return '';
    let v = String(j.ProxyServer).trim();
    if (v.includes('=')) {                       // http=127.0.0.1:7890;https=...
      const m = /(?:https?)=([^;]+)/i.exec(v) || /=([^;]+)/.exec(v);
      v = m ? m[1] : '';
    }
    return normalizeProxy(v);
  } catch { return ''; }
}

function envProxy() {
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    if (process.env[k]) return normalizeProxy(process.env[k]);
  }
  return '';
}

function portOpen(port, timeout = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const fin = (ok) => { if (done) return; done = true; s.destroy(); resolve(ok); };
    s.once('connect', () => fin(true));
    s.once('error', () => fin(false));
    s.setTimeout(timeout, () => fin(false));
  });
}

async function detectProxyCandidates() {
  const list = [];
  const add = (p) => { if (p && !list.includes(p)) list.push(p); };
  add(envProxy());
  add(readWinSystemProxy());
  for (const port of PROBE_PORTS) {
    if (await portOpen(port)) add(`http://127.0.0.1:${port}`);
  }
  return list;
}

/** 返回尝试计划：数组元素为 null（直连）或代理 URL */
async function proxyPlan(url, proxyOpt) {
  const p = String(proxyOpt || 'auto').trim();
  if (p && p !== 'auto') {
    if (p === 'direct' || p === 'none' || p === 'off') return [null];
    return [normalizeProxy(p)];
  }
  const cands = await detectProxyCandidates();
  if (cands.length === 0) return [null];
  const proxies = cands.slice(0, 2);
  // 国内站点优先直连（走国外代理会被 geo 限制）；国外站点优先代理
  return DOMESTIC_RE.test(url) ? [null, ...proxies] : [...proxies, null];
}

// ────────────────────────────── cookies ──────────────────────────────

function findCookies() {
  if (opts.cookies) {
    return exists(opts.cookies) ? opts.cookies : '';
  }
  if (process.env.SDL_COOKIES && exists(process.env.SDL_COOKIES)) return process.env.SDL_COOKIES;
  const cands = [
    path.join(DATA_DIR, 'cookies.txt'),
    path.join(SKILL_DIR, 'cookies.txt'),
    path.join(os.homedir(), 'cookies.txt'),
  ].filter(exists);
  if (cands.length === 0) return '';
  // 多个候选取最近修改的
  return cands.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

// ────────────────────────────── 调用 yt-dlp ──────────────────────────────

function baseEnv() {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;               // 宿主注入的 node shim 会弄坏 yt-dlp 的 JS 挑战
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    delete env[k];
  }
  env.PATH = BIN + path.delimiter + (env.PATH || '');
  // yt-dlp.exe 输出走管道时默认用系统 ANSI 编码（中文 Windows 是 GBK），
  // 统一成 UTF-8，否则中文文件名 / 中文提示会乱码
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';
  return env;
}

function commonArgs(proxyUrl, cookiesFile) {
  const nodePath = exists(NODE_EXE) ? NODE_EXE : process.execPath;
  const args = [
    '--ignore-config',
    '--no-playlist',
    '--retries', '3',
    '--fragment-retries', '3',
    '--ffmpeg-location', BIN,
    '--js-runtimes', `node:${nodePath}`,
    '--remote-components', 'ejs:github',
    '--plugin-dirs', PLUGINS,
    '--extractor-args', `youtubepot-bgutilscript:script_path=${toPosix(BGUTIL_JS)}`,
    '--cache-dir', CACHE_DIR,
    '--proxy', proxyUrl || '',
  ];
  if (opts.cookiesFromBrowser) {
    args.push('--cookies-from-browser', opts.cookiesFromBrowser);
  } else if (cookiesFile) {
    args.push('--cookies', cookiesFile);
  }
  return args;
}

const TRANSIENT_RE = /requested format is not available|ffmpeg exited|unable to download|timed out|timeout|connection (reset|refused|aborted)|ssl|eof|remote end closed|http error 5\d\d|temporary failure/i;

function lastErrorLine(stderr) {
  const lines = String(stderr || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^ERROR:/i.test(lines[i])) return lines[i].replace(/^ERROR:\s*/i, '');
  }
  return lines[lines.length - 1] || 'yt-dlp 退出（无输出）';
}

function friendlyError(msg, hadProxy) {
  const m = msg.toLowerCase();
  const hints = [];
  if (m.includes('sign in to confirm') || m.includes('not a bot')) {
    hints.push('YouTube 需要登录态：用 --cookies-from-browser chrome（或 edge）或 --cookies <cookies.txt>');
  }
  if (m.includes('requested format is not available')) {
    hints.push('常见于 YouTube 临时风控/限流，稍后再试；或检查代理节点与 cookies');
  }
  if (m.includes('not available in your country') || m.includes('geo')) {
    hints.push('地区限制：换个代理节点再试');
  }
  if (m.includes('unsupported url')) hints.push('这个链接不支持');
  if (/(connection|ssl|eof|timed out|timeout|unable to download)/i.test(m) && !hadProxy) {
    hints.push('网络/代理问题：确认代理软件在运行；国内访问 YouTube 必须有代理');
  }
  return hints.length ? `${msg}  ｜ 提示: ${hints.join('；')}` : msg;
}

function runDownloadAttempt(proxyUrl, cookiesFile, attemptOpts) {
  const { outDir, tmpl, clip } = attemptOpts;
  const args = [...commonArgs(proxyUrl, cookiesFile)];
  args.push('--paths', outDir, '-o', tmpl);
  args.push('--print', 'before_dl:SDL|%(title)s');
  args.push('--print', 'after_move:SDL|%(filepath)s');
  args.push('--no-simulate');
  args.push('--no-embed-chapters');

  if (opts.format === 'mp3') {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3',
      '--audio-quality', `${opts.quality}K`, '--embed-thumbnail', '--embed-metadata');
  } else if (opts.format === 'wav') {
    args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'wav', '--embed-metadata');
  } else {
    args.push('-f', VIDEO_FMT, '--merge-output-format', 'mp4', '--embed-metadata');
  }

  if (clip && (clip.start != null || clip.end != null)) {
    const a = clip.start != null ? clip.start : 0;
    const b = clip.end != null ? clip.end : 'inf';
    args.push('--download-sections', `*${a}-${b}`, '--force-keyframes-at-cuts');
  }

  if (!opts.json) args.push('--no-quiet');   // 给人看时保留进度输出

  args.push(opts.url);

  const r = spawnSync(YTDLP, args, {
    env: baseEnv(),
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', opts.json ? 'pipe' : 'inherit'],
  });

  const stdout = decodeOut(r.stdout);
  const stderr = decodeOut(r.stderr);
  if (opts.json && stderr) say(stderr.trim());

  if (r.error) return { ok: false, error: r.error.message };

  let title = '', file = '';
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^SDL\|(.*)$/.exec(line.trim());
    if (!m) continue;
    const val = m[1];
    if (/\.(mp3|wav|mp4|m4a|webm|mkv|opus)$/i.test(val) || /[\\/]/.test(val)) file = val;
    else title = val;
  }

  if (r.status === 0) {
    if (!file || !exists(file)) file = newestOutput(outDir, attemptOpts.startedAt);
    if (!title && file) title = path.basename(file).replace(/\.[^.]+$/, '').replace(/\s*\[[^\]]+\]$/, '');
    return { ok: true, file, title };
  }
  return { ok: false, error: lastErrorLine(stderr || stdout) };
}

// yt-dlp.exe 输出走管道时是系统 ANSI 编码（中文 Windows = GBK），不是 UTF-8。
// 先按严格 UTF-8 解；解不了再按 GBK 解。
function decodeOut(buf) {
  if (!buf) return '';
  if (typeof buf === 'string') return buf;
  if (buf.length === 0) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gbk').decode(buf); } catch { return buf.toString('utf8'); }
  }
}

function newestOutput(dir, since) {
  try {
    const files = fs.readdirSync(dir).map(n => path.join(dir, n))
      .filter(p => { try { const st = fs.statSync(p); return st.isFile() && st.mtimeMs >= since - 2000; } catch { return false; } })
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    return files[0] || '';
  } catch { return ''; }
}

// ────────────────────────────── 子命令 ──────────────────────────────

function outJson(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function doStatus() {
  const v = (cmd, args) => {
    try {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, windowsHide: true });
      return (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || '';
    } catch { return ''; }
  };
  const cookies = findCookies();
  const sysProxy = readWinSystemProxy();
  const st = {
    ok: binProblems().length === 0,
    skill_dir: SKILL_DIR,
    bin: {
      missing: binProblems().map(p => path.relative(SKILL_DIR, p)),
      yt_dlp: exists(YTDLP) ? v(YTDLP, ['--version']) : null,
      node: exists(NODE_EXE) ? v(NODE_EXE, ['--version']) : null,
      ffmpeg: exists(FFMPEG) ? v(FFMPEG, ['-version']) : null,
      bgutil: exists(BGUTIL_JS),
    },
    cookies: cookies ? { path: cookies, mtime: fs.statSync(cookies).mtime.toISOString() } : null,
    proxy: { system: sysProxy || null },
    out_dir: opts.out || path.join(os.homedir(), 'Downloads', '音视频下载'),
  };
  if (opts.json) { outJson(st); return; }
  const yn = (x) => (x ? '✓' : '✗');
  console.log(`skill 目录: ${st.skill_dir}`);
  console.log(`${yn(st.bin.yt_dlp)} yt-dlp: ${st.bin.yt_dlp || '缺失'}`);
  console.log(`${yn(st.bin.ffmpeg)} ffmpeg: ${st.bin.ffmpeg || '缺失'}`);
  console.log(`${yn(st.bin.node)} node:   ${st.bin.node || '缺失'}`);
  console.log(`${yn(st.bin.bgutil)} bgutil: ${st.bin.bgutil ? '就位' : '缺失'}`);
  if (st.bin.missing.length) console.log(`  缺失项: ${st.bin.missing.join(', ')}`);
  console.log(`cookies: ${cookies || '无（YouTube 可能需要）'}`);
  console.log(`系统代理: ${sysProxy || '无'}`);
  console.log(`输出目录: ${st.out_dir}`);
}

function doInfo() {
  if (!opts.url) { say('缺少 URL'); process.exit(2); }
  const args = [...commonArgs(null, findCookies())];
  args.push('--dump-single-json', '--skip-download', '--quiet', '--no-warnings', opts.url);
  const r = spawnSync(YTDLP, args, {
    env: baseEnv(), windowsHide: true, maxBuffer: 128 * 1024 * 1024, timeout: 180000,
  });
  const infoOut = decodeOut(r.stdout);
  const infoErr = decodeOut(r.stderr);
  if (r.status !== 0) {
    const msg = friendlyError(lastErrorLine(infoErr || infoOut), false);
    if (opts.json) outJson({ ok: false, error: msg }); else console.error('✗ ' + msg);
    process.exit(1);
  }
  let info;
  try { info = JSON.parse(infoOut); } catch (e) {
    if (opts.json) outJson({ ok: false, error: '解析输出失败: ' + e.message }); else console.error('解析输出失败');
    process.exit(1);
  }
  const formats = info.formats || [];
  const heights = [...new Set(formats.filter(f => f.vcodec && f.vcodec !== 'none' && f.height).map(f => f.height))].sort((a, b) => a - b);
  const res = {
    ok: true,
    title: info.title || '',
    duration: info.duration || null,
    duration_text: info.duration ? fmtDuration(info.duration) : '',
    uploader: info.uploader || info.channel || '',
    webpage_url: info.webpage_url || opts.url,
    heights,
    ext: info.ext || '',
  };
  if (opts.json) { outJson(res); return; }
  console.log(`标题: ${res.title}`);
  if (res.duration) console.log(`时长: ${res.duration_text}`);
  if (res.uploader) console.log(`作者: ${res.uploader}`);
  if (heights.length) console.log(`视频清晰度: ${heights.map(h => h + 'p').join(' / ')}`);
  else console.log('视频清晰度: 无（纯音频）');
}

function fmtDuration(sec) {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

async function doDownload() {
  const t0 = Date.now();
  const clip = parseClip(opts.clipRaw);
  if (clip === null) {
    const msg = `--clip 格式不对: "${opts.clipRaw}"（要像 0:10-0:40 / 1:00-1:15 / 90-110）`;
    if (opts.json) outJson({ ok: false, error: msg }); else say('✗ ' + msg);
    process.exit(2);
  }
  if (!['mp3', 'wav', 'mp4'].includes(opts.format)) {
    const msg = `不支持的格式: ${opts.format}（mp3 / wav / mp4）`;
    if (opts.json) outJson({ ok: false, error: msg }); else say('✗ ' + msg);
    process.exit(2);
  }

  const outDir = opts.out ? path.resolve(opts.out) : path.join(os.homedir(), 'Downloads', '音视频下载');
  fs.mkdirSync(outDir, { recursive: true });

  const cookiesFile = opts.cookiesFromBrowser ? '' : findCookies();
  const tmpl = clip.label ? `%(title)s [${clip.label}].%(ext)s` : '%(title)s.%(ext)s';

  const plan = await proxyPlan(opts.url, opts.proxy);
  let lastErr = '';
  let lastProxy = null;
  for (const proxy of plan) {
    for (let retry = 0; retry < 2; retry++) {
      if (plan.length > 1 || retry > 0) {
        say(`  → 尝试${proxy ? '代理 ' + proxy : '直连'}${retry > 0 ? '（重试）' : ''}…`);
      }
      lastProxy = proxy;
      const r = runDownloadAttempt(proxy, cookiesFile, { outDir, tmpl, clip, startedAt: Date.now() });
      if (r.ok) {
        const res = {
          ok: true,
          file: r.file || null,
          title: r.title || '',
          format: opts.format,
          clip: clip.label || null,
          proxy: proxy || 'direct',
          cookies: opts.cookiesFromBrowser ? `browser:${opts.cookiesFromBrowser}` : (cookiesFile || null),
          elapsed_sec: Math.round((Date.now() - t0) / 100) / 10,
        };
        if (opts.json) outJson(res);
        else console.log(`✓ 完成: ${res.file}  (${res.elapsed_sec}s)`);
        return;
      }
      lastErr = r.error;
      if (!TRANSIENT_RE.test(lastErr) || retry >= 1) break;
      say('  ↻ 瞬时失败，重试一次…');
    }
  }

  const err = friendlyError(lastErr, !!lastProxy);
  if (opts.json) outJson({ ok: false, error: err, elapsed_sec: Math.round((Date.now() - t0) / 100) / 10 });
  else console.error('✗ 失败: ' + err);
  process.exit(1);
}

// ────────────────────────────── main ──────────────────────────────

async function main() {
  parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return; }
  if (!ensureBin()) process.exit(1);
  if (opts.status) { doStatus(); return; }
  if (opts.info) { doInfo(); return; }
  if (!opts.url) { console.log(usage()); process.exit(2); }
  await doDownload();
}

main().catch((e) => {
  if (opts.json) outJson({ ok: false, error: String(e && e.message || e) });
  else console.error('✗ ' + (e && e.message || e));
  process.exit(1);
});
