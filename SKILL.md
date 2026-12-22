---
name: av-downloader
description: >
  音视频下载 + 调式识别（独立 CLI，开箱即用）：从 YouTube、B站、网易云音乐、抖音等 1000+ 站点下载
  音频 / 视频（MP3 / WAV / MP4），支持按分秒裁剪片段；也能识别本地音频的调式（key，libKeyFinder）。
  不依赖网页服务，不依赖系统 Python/Node。
  Use when 用户要下载某个视频/音乐链接、要截取某段视频片段、要视频 mp4 或音频 mp3/wav、
  要识别某首歌/某段音频是什么调（key / 调式）。
  不处理：整个站点批量爬取、需要登录他人账号的操作。
metadata:
  version: "1.0.0"
---

# 音视频下载（av-downloader）

独立的一个 skill：入口只有本目录的 **`sdl.cmd`**（内部调 `scripts/sdl.mjs` + 自带的 yt-dlp / ffmpeg / node）。
不依赖任何别的程序或服务，也不要求系统里装过 Python / Node。

**第一次运行会自动把运行组件下到 `bin/`**（约 77MB 压缩包，解压后约 105MB，一次性，之后完全本地）。`--status` 看是否就绪。

## 常用命令

```bash
sdl.cmd <url>                          # 默认下载 MP3（192kbps）
sdl.cmd <url> -f mp4                   # 下载视频 MP4（h264+aac，最高画质）
sdl.cmd <url> -f wav                   # WAV
sdl.cmd <url> -f mp4 --clip 1:00-1:15  # 裁剪片段（分:秒-分:秒；也支持纯秒数 60-75）
sdl.cmd <url> -q 320                   # MP3 码率 128/192/320
sdl.cmd <url> -o D:/some/dir           # 输出目录（默认 E:/music）
sdl.cmd --info <url>                   # 只看标题/时长/可用清晰度，不下载
sdl.cmd --status                       # 环境自检（组件 / cookies / 代理）
sdl.cmd <url> --json                   # 给程序解析：单行 JSON 结果
sdl.cmd --key "E:/music/某首歌.mp3"    # 识别本地音频的调式（key）
```

Windows 的 cmd / PowerShell 直接跑 `sdl.cmd ...`；Git Bash 里写 `cmd //c sdl.cmd <参数...>`
（参数直接跟在后面，**不要**把整条命令再包一层引号，否则带空格的路径会被拆错）。
`<skill目录>` = 本 SKILL.md 所在目录。

**`--json` 结果**：

```json
{"ok":true,"file":"C:\\Users\\x\\Downloads\\音视频下载\\标题 [1：00-1：15].mp4",
 "title":"标题","format":"mp4","clip":"1：00-1：15","proxy":"http://127.0.0.1:7892",
 "cookies":null,"elapsed_sec":12.4}
```

失败：`{"ok":false,"error":"……（带中文提示）"}`，退出码非 0。

## 调式识别（`--key`）

```bash
sdl.cmd --key "E:/music/某首歌.mp3"            # 人话输出
sdl.cmd --key "E:/music/某首歌.mp3" --json     # JSON
```

内部用 **libKeyFinder**（KeyFinder 的核心库，音高轮廓 + 余弦相似度分类），ffmpeg 解码成
单声道 44.1kHz PCM 后流式喂给 `bin/kf.exe`。整首歌约 1 秒出结果。

```json
{"ok":true,"key":"Ab minor","key_short":"Abm","key_sharp":"G#m","score":0.9027,
 "seconds":149.3,"candidates":[{"key":"Ab minor","score":0.9027},{"key":"B major","score":0.8998},…],
 "file":"E:\\music\\xxx.mp3","elapsed_sec":0.8}
```

- `score` 是与最佳音调轮廓的余弦相似度（0~1）；`candidates` 是前 5 名，**分数接近说明调性模糊**
  （常见于带大量经过音 / 蓝调 / 短片段），此时把前几名一起给用户看。
- 短片段（十几秒）准确度明显下降，建议至少 30 秒以上。
- 只识别调式（key），**不识别 BPM**。

## cookies（YouTube 报「Sign in to confirm you're not a bot」时才需要）

三种拿法，优先第一种：

- **`sdl.cmd --cookies-login`** —— 弹出一个独立的浏览器窗口（不影响日常浏览器），
  在里面登录 YouTube 一次；检测到 YouTube 登录态（LOGIN_INFO）后会**先等约 35 秒让浏览器把登录态存盘**
  （存盘后下次 cookies 失效时不用重新登录，会自动重新导出），再导出到
  `<skill>/data/cookies.txt` 并退出。默认等 300 秒（`--timeout 秒` 可调），`--browser chrome|edge` 指定浏览器。
  登录用的浏览器 profile 放在 `%LOCALAPPDATA%\av-downloader\chrome-profile`（不占 skill 目录；`SDL_STATE_DIR` 可改位置）。
  **全新电脑 / Chrome 136+（App-Bound 加密）上这是唯一稳的拿法。**
- `--cookies <cookies.txt 路径>` —— 已导出的 Netscape 格式文件
- `--cookies-from-browser chrome`（或 `edge`）—— 读本机浏览器登录态；
  注意 Chrome 136+ 的 App-Bound 加密、以及浏览器开着时数据库被锁，可能失败（失败就用 `--cookies-login`）
- 不传时自动找：`<skill>/data/cookies.txt`、`<skill>/cookies.txt`、`~/cookies.txt`（取最新的）

## 代理

默认 `--proxy auto`：读环境变量 → Windows 系统代理 → 探测常见本地端口（7897/7890/7892/10809 等）。
国内站点（B站/网易云/抖音…）优先直连，国外站点（YouTube）优先代理；失败会自动换另一种再试。

- `--proxy direct` 强制直连；`--proxy http://127.0.0.1:7890` 指定代理
- YouTube 必须有可用代理；B站/网易云/抖音走国外代理会被地区限制

## 常见报错

| 报错关键词 | 处理 |
|---|---|
| `Sign in to confirm you're not a bot` | 跑一次 `sdl.cmd --cookies-login` 登录；或 `--cookies <cookies.txt>` |
| `Requested format is not available` | YouTube 临时风控/限流：稍等重试，或换代理节点 / 更新 cookies |
| `not available in your country` | 地区限制：换代理节点（如美国） |
| `connection / SSL / timed out` | 检查代理软件是否在运行（YouTube 必须走代理） |

## 组成

- `sdl.cmd` —— 入口（找不到 `bin/` 会先跑 `scripts/bootstrap.ps1` 自动安装）
- `scripts/sdl.mjs` —— 编排：参数解析 / 代理探测 / cookies 查找与登录导出 / 调 yt-dlp / 输出 JSON
- `scripts/bootstrap.ps1` —— 从 GitHub Release（tag `skill-bin-v1`）下载 `bin/` 运行组件
- `bin/` —— 运行时（首次自动填充，也可手动拷入离线用）：`yt-dlp.exe` 2026.12.12、`ffmpeg.exe`、
  `node.exe`、`bgutil_server/`（PO Token）、`plugins/bgutil/yt_dlp_plugins/`、
  `kf.exe` + `fftw3.dll`（调式识别，libKeyFinder 2.2.2 + FFTW 3.3.10，均为 GPL 授权）
- `cache/` —— YouTube JS 挑战求解脚本缓存（固定版本，离线可用）
- `data/cookies.txt` —— 可选：放这里会被自动识别（`SDL_COOKIES` 环境变量也可指定路径）
- 想更新：删掉 `bin/` 再运行即可；`SDL_BIN_URL` 环境变量可指向自定义/镜像下载地址
