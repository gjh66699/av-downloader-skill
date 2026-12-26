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

import { spawn, spawnSync } from 'node:child_process';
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
const KF = path.join(BIN, 'kf' + EXE);
const BGUTIL_JS = path.join(BIN, 'bgutil_server', 'build', 'generate_once.js');
const PLUGINS = path.join(BIN, 'plugins');
const CACHE_DIR = path.join(SKILL_DIR, 'cache');
const DATA_DIR = path.join(SKILL_DIR, 'data');
// 会越用越大的状态（Chrome 登录 profile）不放在 skill 目录里，免得 skill 本身不断膨胀
const STATE_DIR = process.env.SDL_STATE_DIR
  ? path.resolve(process.env.SDL_STATE_DIR)
  : path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'av-downloader');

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
  cookiesLogin: false,
  browser: '',
  timeout: '300',
  proxy: 'auto',
  info: false,
  status: false,
  key: '',
  bpm: '',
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
  -o, --out <目录>               输出目录（默认 E:/music）
      --cookies <文件>           cookies.txt（Netscape 格式）
      --cookies-from-browser <browser[:profile]>  从浏览器读 cookies，如 chrome / edge
      --cookies-login            弹出独立浏览器窗口登录一次，自动导出 cookies.txt 到 data/
                                 可配 --browser <chrome|edge> 和 --timeout <秒>（默认 300）
      --proxy <auto|direct|URL>  代理策略（默认 auto：自动探测）
      --info                     只看信息（标题/时长/可用清晰度），不下载
      --status                   环境自检（依赖/版本/cookies/代理）
      --key <音频文件>           识别本地音频的调式 + BPM（libKeyFinder + BTrack）
      --bpm <音频文件>           只重点看 BPM（也会一并输出调式）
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
      case '--cookies-login': opts.cookiesLogin = true; break;
      case '--browser': opts.browser = need(); break;
      case '--timeout': opts.timeout = need(); break;
      case '--proxy': opts.proxy = need(); break;
      case '--info': opts.info = true; break;
      case '--status': opts.status = true; break;
      case '--key': opts.key = need(); break;
      case '--bpm': opts.bpm = need(); break;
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
  const need = [YTDLP, FFMPEG, NODE_EXE, BGUTIL_JS, path.join(PLUGINS, 'bgutil', 'yt_dlp_plugins'),
    KF, path.join(BIN, 'fftw3.dll')];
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

// ────────────────────────────── cookies 登录（独立 Chrome 窗口 + CDP 导出）──────────────────────────────
// 为什么不用 --cookies-from-browser：Chrome 136+ 在 Windows 上开了 App-Bound 加密，yt-dlp 解不开；
// 而且浏览器开着的时候 cookies 数据库被锁。这里用临时 profile 启动独立窗口（不影响日常浏览器），
// 通过 CDP 读 cookie，等 youtube.com 出现 LOGIN_INFO（真正登录态）后导出 Netscape cookies.txt。

const BROWSER_PATHS = {
  chrome: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
  edge: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  brave: ['C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
};
const LOGIN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser(name) {
  for (const n of (name ? [name] : Object.keys(BROWSER_PATHS))) {
    for (const p of (BROWSER_PATHS[n] || [])) if (exists(p)) return { name: n, exe: p };
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

function toNetscape(cookies) {
  const lines = ['# Netscape HTTP Cookie File', '# Generated by av-downloader skill', ''];
  for (const c of cookies) {
    const name = c.name || '', value = c.value || '';
    if (!name || /[\r\n]/.test(value)) continue;
    const domain = c.domain || '';
    const p = c.path || '/';
    const includeSub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
    let exp = Math.floor(Number(c.expires ?? -1));
    if (!(exp > 0)) exp = 0;
    lines.push([domain, includeSub, p, c.secure ? 'TRUE' : 'FALSE', String(exp), name, value].join('\t'));
  }
  return lines.join('\n') + '\n';
}

function ytLoggedIn(cookies) {
  return cookies.some((c) => c.name === 'LOGIN_INFO' && String(c.domain || '').includes('youtube.com'));
}

// Chrome profile 里纯缓存的部分：删了 Chrome 会自己重建，登录态只靠 Local State + Cookies
const PROFILE_KEEP = new Set(['Local State', 'Default']);            // profile 根目录只留这两样
const PROFILE_CACHE = [
  'Cache', 'Code Cache', 'GPUCache', 'GrShaderCache', 'ShaderCache', 'GraphiteDawnCache',
  'DawnGraphiteCache', 'DawnWebGPUCache', 'Service Worker', 'Web Applications', 'Shared Dictionary',
  'blob_storage', 'CacheStorage', 'Session Storage', 'Sessions', 'Sessions_Encrypted',
];
async function trimProfile(profile) {
  const rm = async (p) => {
    for (let i = 0; i < 3; i++) {
      try { fs.rmSync(p, { recursive: true, force: true }); return; } catch { await sleep(500); }
    }
  };
  for (const name of fs.readdirSync(profile)) {
    if (!PROFILE_KEEP.has(name)) await rm(path.join(profile, name));
  }
  for (const name of PROFILE_CACHE) await rm(path.join(profile, 'Default', name));
}

// 浏览器刚关的那几秒，缓存文件还占着删不掉；主进程不等它，另起一个后台进程 8 秒后再清，清完自己退出
function trimProfileLater(profile) {
  const code = `
    const fs = require('fs'), path = require('path');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const rm = async (p) => { for (let i = 0; i < 5; i++) { try { fs.rmSync(p, { recursive: true, force: true }); return; } catch { await sleep(3000); } } };
    (async () => {
      await sleep(8000);
      const dir = ${JSON.stringify(profile)};
      for (const n of fs.readdirSync(dir)) { if (n !== 'Local State' && n !== 'Default') await rm(path.join(dir, n)); }
      for (const n of ${JSON.stringify(PROFILE_CACHE)}) await rm(path.join(dir, 'Default', n));
    })();`;
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

async function doCookiesLogin() {
  const timeoutMs = Math.max(20, parseInt(opts.timeout || '300', 10) || 300) * 1000;
  const fail = (msg) => {
    if (opts.json) outJson({ ok: false, error: msg }); else say('✗ ' + msg);
    process.exitCode = 1;
  };
  const found = findBrowser(opts.browser || '');
  if (!found) { fail('没找到 Chrome / Edge 浏览器'); return; }
  const outFile = opts.cookies ? path.resolve(opts.cookies) : path.join(DATA_DIR, 'cookies.txt');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  const port = await freePort();
  // 持久化 profile：下次直接复用这个已登录的会话，不用重新登录
  const profile = path.join(STATE_DIR, 'chrome-profile');
  fs.mkdirSync(profile, { recursive: true });
  await trimProfile(profile);   // 开浏览器前先清掉上次没清干净的缓存（这时文件没被占用）
  say(`[browser] ${found.name}: ${found.exe}`);
  const proc = spawn(found.exe, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--disk-cache-size=1048576',      // 1MB 磁盘缓存：这个 profile 只用来登录，不需要缓存视频
    '--disable-component-update', '--disable-background-networking',   // 不让它每次开都下载几十 MB 组件
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--new-window', 'https://www.youtube.com/',
  ], { stdio: 'ignore' });

  let ws = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try { if (ws) ws.close(); } catch { /* ignore */ }
    try {
      if (IS_WIN) spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
      else proc.kill();
    } catch { /* ignore */ }
    await sleep(500);
    trimProfileLater(profile);   // profile 保留（下次复用登录态），缓存交给后台进程慢慢清
  };
  // 兜底：任何一步卡住都不能让进程挂着不退
  const watchdog = setTimeout(async () => {
    say('✗ 登录流程卡住，已强制结束');
    await cleanup();
    process.exit(1);
  }, timeoutMs + 60000);
  watchdog.unref?.();

  const getJson = async (u) => {
    const r = await fetch(u, { signal: AbortSignal.timeout(5000) });
    return r.json();
  };

  try {
    let up = false;
    for (let i = 0; i < 80 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).ok; } catch { /* retry */ }
      if (!up) await sleep(250);
    }
    if (!up) throw new Error('浏览器调试端口启动超时');

    say('[login] 已弹出独立浏览器窗口，请在里面登录 YouTube（不影响你平时用的浏览器）。');
    say('[login] 登录完会自动导出，不用点任何按钮。');

    const deadline = Date.now() + timeoutMs;
    let miss = 0;
    while (Date.now() < deadline && !ws) {
      let targets = null;
      try {
        targets = await getJson(`http://127.0.0.1:${port}/json/list`);
      } catch { /* browser may still be starting */ }
      if (Array.isArray(targets)) {
        const page = targets.find((t) => t.type === 'page' && /youtube\.com|google\.com/.test(t.url || '') && t.webSocketDebuggerUrl);
        if (page) {
          const sock = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((res, rej) => {
            sock.onopen = res;
            sock.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
            const t = setTimeout(() => rej(new Error('CDP WebSocket 连接超时')), 8000);
            t.unref?.();
          });
          ws = sock;
          break;
        }
        miss++;
        if (miss > 40) throw new Error('浏览器窗口已被关闭（未完成登录）');
      }
      await sleep(500);
    }
    if (!ws) throw new Error('连不上浏览器调试接口');

    let seq = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      } catch { /* ignore */ }
    };
    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP 超时')); } }, 15000);
      timer.unref?.();
      pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(m.error.message || 'CDP error'));
        else resolve(m.result || {});
      });
      try { ws.send(JSON.stringify({ id, method, params: params || {} })); } catch (e) { reject(e); }
    });

    let lastHint = 0;
    let navSent = false;
    let polls = 0;
    const loopStart = Date.now();
    while (Date.now() < deadline) {
      if (!navSent && Date.now() - loopStart > 3000) {
        navSent = true;
        try { await rpc('Page.navigate', { url: LOGIN_URL }); } catch {}
      }
      let cookies = [];
      try { cookies = (await rpc('Network.getAllCookies')).cookies || []; } catch { /* retry */ }
      polls++;
      if (ytLoggedIn(cookies)) {
        if (polls > 2) {
          // Chrome 把新写的 cookie 攒够 30 秒才落进 profile 的数据库；
          // 检测到登录就立刻强杀，登录态会丢（下次又得重登），所以等它写完再关
          say('[login] 正在保存登录态（约 35 秒，请不要关窗口）…');
          await sleep(35000);
          try { cookies = (await rpc('Network.getAllCookies')).cookies || cookies; } catch { /* 用上一次的 */ }
        }
        fs.writeFileSync(outFile, toNetscape(cookies), 'utf8');
        const sites = new Set(cookies.map((c) => c.domain)).size;
        if (opts.json) outJson({ ok: true, file: outFile, cookies: cookies.length, sites });
        else console.log(`✓ 已导出 ${cookies.length} 条 cookie（${sites} 个站点）→ ${outFile}`);
        return;
      }
      if (Date.now() - lastHint > 20000) {
        say(`[waiting] 等待登录中…（已读到 ${cookies.length} 条 cookie，还差 YouTube 登录态）`);
        lastHint = Date.now();
      }
      await sleep(2000);
    }
    throw new Error(`等待登录超时（${timeoutMs / 1000}s）`);
  } catch (e) {
    fail(e.message || String(e));
  } finally {
    clearTimeout(watchdog);
    await cleanup();
    process.exit(process.exitCode ?? 0);   // 不等残留的浏览器句柄，直接退出
  }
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
    hints.push('YouTube 需要登录态：先跑一次 --cookies-login（弹独立窗口登录一次，之后自动复用登录态）');
  }
  if (m.includes('requested format is not available')) {
    hints.push('常见于 YouTube 临时风控/限流，稍后再试；或检查代理节点与 cookies');
  }
  if (m.includes('no media links found')) {
    hints.push('该曲拿不到播放链接：常见于 VIP 付费单曲或版权受限，公开非 VIP 曲可以直接下');
  } else if (m.includes('not available in your country')) {
    hints.push('地区限制：换个代理节点再试');
  }
  if (m.includes('unsupported url')) hints.push('这个链接不支持');
  const http4xx = /http error 4\d\d/.test(m);
  if (http4xx) hints.push('链接无效或内容已删除（4xx），检查一下地址');
  if (/(connection|ssl|eof|timed out|timeout|unable to download)/i.test(m) && !hadProxy && !http4xx) {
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
    // 整段严格 UTF-8 解不开，多半是个别行混了 GBK（比如系统 socket 报错里的中文）。
    // 整段回退 GBK 会把其余 UTF-8 的行也弄成乱码，所以改成逐行解。
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    const gbk = new TextDecoder('gbk');
    const line = (b) => {
      try { return utf8.decode(b); } catch { try { return gbk.decode(b); } catch { return b.toString('utf8'); } }
    };
    const out = [];
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0x0A) { out.push(line(buf.subarray(start, i))); start = i + 1; }
    }
    if (start < buf.length) out.push(line(buf.subarray(start)));
    return out.join('\n');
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
      keyfinder: exists(KF),
      bgutil: exists(BGUTIL_JS),
    },
    cookies: cookies ? { path: cookies, mtime: fs.statSync(cookies).mtime.toISOString() } : null,
    proxy: { system: sysProxy || null },
    out_dir: opts.out || 'E:/music',
  };
  if (opts.json) { outJson(st); return; }
  const yn = (x) => (x ? '✓' : '✗');
  console.log(`skill 目录: ${st.skill_dir}`);
  console.log(`${yn(st.bin.yt_dlp)} yt-dlp: ${st.bin.yt_dlp || '缺失'}`);
  console.log(`${yn(st.bin.ffmpeg)} ffmpeg: ${st.bin.ffmpeg || '缺失'}`);
  console.log(`${yn(st.bin.node)} node:   ${st.bin.node || '缺失'}`);
  console.log(`${yn(st.bin.keyfinder)} kf:     ${st.bin.keyfinder ? '就位（调式识别）' : '缺失'}`);
  console.log(`${yn(st.bin.bgutil)} bgutil: ${st.bin.bgutil ? '就位' : '缺失'}`);
  if (st.bin.missing.length) console.log(`  缺失项: ${st.bin.missing.join(', ')}`);
  console.log(`cookies: ${cookies || '无（YouTube 可能需要）'}`);
  console.log(`系统代理: ${sysProxy || '无'}`);
  console.log(`输出目录: ${st.out_dir}`);
}

async function doInfo() {
  if (!opts.url) { say('缺少 URL'); process.exit(2); }
  const cookiesFile = opts.cookiesFromBrowser ? '' : findCookies();
  const plan = await proxyPlan(opts.url, opts.proxy);
  let lastErr = '', lastProxy = null, info = null;
  for (const proxy of plan) {
    const args = [...commonArgs(proxy, cookiesFile)];
    args.push('--dump-single-json', '--skip-download', '--quiet', '--no-warnings', opts.url);
    const r = spawnSync(YTDLP, args, {
      env: baseEnv(), windowsHide: true, maxBuffer: 128 * 1024 * 1024, timeout: 180000,
    });
    const infoOut = decodeOut(r.stdout);
    const infoErr = decodeOut(r.stderr);
    if (r.status === 0) {
      try { info = JSON.parse(infoOut); lastErr = ''; break; } catch (e) { lastErr = '解析输出失败: ' + e.message; lastProxy = proxy; }
    } else {
      lastErr = lastErrorLine(infoErr || infoOut);
      lastProxy = proxy;
    }
  }
  if (!info) {
    const msg = friendlyError(lastErr || '未知错误', !!lastProxy);
    if (opts.json) outJson({ ok: false, error: msg }); else console.error('✗ ' + msg);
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

  const outDir = opts.out ? path.resolve(opts.out) : 'E:/music';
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

// ────────────────────────────── 调式与 BPM 识别（libKeyFinder + BTrack） ──────────────────────────────

const SHARP_OF = { Ab: 'G#', Bb: 'A#', Db: 'C#', Eb: 'D#', Gb: 'F#' };

function sharpName(short) {
  const m = /^([A-G]b?)(m?)$/.exec(String(short || ''));
  if (!m) return short;
  const t = SHARP_OF[m[1]];
  return t ? t + m[2] : short;
}

function doKey() {
  const target = opts.key || opts.bpm;
  const wantBpmFirst = !opts.key && !!opts.bpm;
  const file = path.resolve(target);
  const fail = (msg, code = 1) => {
    if (opts.json) outJson({ ok: false, error: msg });
    else console.error('✗ ' + msg);
    process.exit(code);
  };
  if (!exists(file)) fail(`找不到文件: ${file}`, 2);
  if (!fs.statSync(file).isFile()) fail(`不是文件: ${file}`, 2);
  if (!exists(KF)) fail('缺少 bin/kf.exe（libKeyFinder / BTrack 命令行），重新运行一次让 bootstrap 补齐', 1);

  const t0 = Date.now();
  const ff = spawn(FFMPEG, ['-v', 'error', '-nostdin', '-i', file, '-ac', '1', '-ar', '44100', '-f', 's16le', '-'],
    { windowsHide: true });
  const kf = spawn(KF, ['--json'], { windowsHide: true });

  let kfOut = '', kfErr = '', ffErr = '';
  kf.stdout.on('data', (d) => { kfOut += d; });
  kf.stderr.on('data', (d) => { kfErr += d; });
  ff.stderr.on('data', (d) => { ffErr += d; });
  ff.on('error', (e) => { ffErr += e.message; });
  kf.on('error', (e) => fail('无法启动 kf.exe: ' + e.message));
  ff.stdout.pipe(kf.stdin);
  kf.stdin.on('error', () => { });   // ffmpeg 提前结束时的 EPIPE，忽略
  ff.stdout.on('error', () => { });

  kf.on('close', (code) => {
    let res = null;
    try { res = JSON.parse(kfOut.trim()); } catch { res = null; }
    if (code !== 0 || !res || !res.ok) {
      const raw = (ffErr || kfErr || '识别失败').trim().split(/\r?\n/).filter(Boolean).pop() || '识别失败';
      const msg = /no audio|invalid data/i.test(raw)
        ? `解码不出音频（不是音频文件，或格式不支持）: ${path.basename(file)}`
        : raw;
      return fail(msg);
    }
    res.file = file;
    res.key_sharp = sharpName(res.key_short);
    if (!(res.bpm > 0)) res.bpm = null;
    res.elapsed_sec = Math.round((Date.now() - t0) / 100) / 10;
    if (opts.json) { outJson(res); return; }
    const keyLine = res.key_short === '-'
      ? '调式: 无法判断（接近静音或无明显调性）'
      : `调式: ${res.key_sharp}（${res.key}）  得分 ${Number(res.score).toFixed(3)}`;
    const alts = (res.bpm_alternatives || []).map((a) => a.bpm).filter(Boolean);
    const bpmLine = res.bpm
      ? `BPM: ${Number(res.bpm).toFixed(Number.isInteger(res.bpm) ? 0 : 1)}  节拍稳定度 ${Number(res.bpm_confidence ?? 0).toFixed(2)}` +
        (alts.length ? `（半速/倍速备选: ${alts.join(' / ')}）` : '')
      : 'BPM: 无法判断（片段太短或节奏不明显，建议 30 秒以上）';
    const rest = (res.candidates || []).slice(1, 4)
      .map((c) => `${sharpName(c.key_short)} ${Number(c.score).toFixed(3)}`).join(' · ');
    if (wantBpmFirst) {
      console.log(bpmLine);
      console.log(keyLine);
    } else {
      console.log(keyLine);
      console.log(bpmLine);
    }
    if (rest) console.log(`其他调式候选: ${rest}`);
  });
}

// ────────────────────────────── main ──────────────────────────────

async function main() {
  parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return; }
  if (opts.cookiesLogin) { await doCookiesLogin(); return; }
  if (!ensureBin()) process.exit(1);
  if (opts.status) { doStatus(); return; }
  if (opts.key || opts.bpm) { doKey(); return; }
  if (opts.info) { await doInfo(); return; }
  if (!opts.url) { console.log(usage()); process.exit(2); }
  await doDownload();
}

main().catch((e) => {
  if (opts.json) outJson({ ok: false, error: String(e && e.message || e) });
  else console.error('✗ ' + (e && e.message || e));
  process.exit(1);
});
