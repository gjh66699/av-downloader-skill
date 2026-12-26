---
name: av-downloader
description: "音视频下载 + 调式/BPM 识别（独立 CLI）：从 YouTube、B站、网易云、抖音等 1000+ 站点下载 MP3/WAV/MP4、按分秒裁剪片段，识别本地音频调式（key）和速度（BPM/tempo）。不处理批量爬站、他人账号登录。"
metadata:
  version: "1.1.0"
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
sdl.cmd --key "E:/music/某首歌.mp3"    # 识别本地音频的调式 + BPM
sdl.cmd --bpm "E:/music/某首歌.mp3"    # 重点看 BPM（同时输出调式）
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

## 调式与 BPM 识别（`--key` / `--bpm`）

```bash
sdl.cmd --key "E:/music/某首歌.mp3"            # 调式 + BPM 一起报
sdl.cmd --bpm "E:/music/某首歌.mp3"            # BPM 优先展示（也带调式）
sdl.cmd --key "E:/music/某首歌.mp3" --json     # JSON
```

内部都在 `bin/kf.exe` 一个文件里：调式用 **libKeyFinder**（音高轮廓 + 余弦相似度），
BPM 用 **BTrack**（节拍跟踪 + 相邻节拍间隔一致性均值，无 Python、无额外 DLL）。
ffmpeg 解码成单声道 44.1kHz PCM 流式喂入，整首歌约 1 秒出结果。

```json
{"ok":true,"key":"Ab minor","key_short":"Abm","key_sharp":"G#m","score":0.9027,
 "bpm":90,"bpm_exact":89.9,"bpm_confidence":0.87,"bpm_alternatives":[{"bpm":45,"label":"half"},{"bpm":180,"label":"double"}],
 "seconds":149.3,"candidates":[{"key":"Ab minor","key_short":"Abm","score":0.9027},{"key":"B major","key_short":"B","score":0.8998}],
 "file":"E:\\music\\xxx.mp3","elapsed_sec":0.9}
```

注意（给用户解读结果时要遵守）：

- **BPM**：`bpm` 是主速度，`bpm_alternatives` 是半速/倍速（half / double）。
  **半速/倍速歧义是节奏识别的固有现象**（例如 75 与 150、174 与 87 都可能成立），不确定时把半/倍速备选一起给用户。
  `bpm_confidence` 是节拍稳定度（0~1，表示节拍间隔有多整齐，不代表半/倍速一定选对）。
- **调式**：`score` 是余弦相似度，`candidates` 是前 5 名。libKeyFinder 容易在**关系大小调**之间摇摆
  （如 G#m 与 B major，调号相同），调号更可靠；大小调或候选分数接近时，连同平行调一起说明。
- 建议音频 **30 秒以上**，十几秒短片段的调式和 BPM 都不太可靠；纯环境音/说话声 BPM 可能无意义。
- 实测参考（有公开数据的样本）：Fell So Deep → G#m、BPM 90（公开 90）；Ariana 版 Last Christmas → BPM 103（公开 103）。

## 各平台实测边界（2026-12 实测）

- **YouTube**：稳定可用（配合 `--cookies-login` 登录态 + 代理 + bgutil）。
- **B站**：稳定可用（默认直连）。
- **网易云音乐**：非 VIP 公开曲可直接下载；VIP / 版权单曲报 `No media links found`（属版权限制，不是代理问题）。
- **抖音**：**目前不稳定**。yt-dlp 的 Douyin 提取器容易被风控拦（报 `Fresh cookies ... are needed`），
  即便塞入刚取的匿名 cookies 也可能失败；用户给的抖音链接下不了就如实说明，不要反复空耗重试。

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
  `kf.exe` + `fftw3.dll`（调式 + BPM 识别：libKeyFinder 2.2.2 + BTrack 1.0.7 + FFTW 3.3.10，GPL/BSD 授权；
  自写封装源码在 `src/`）
- `cache/` —— YouTube JS 挑战求解脚本缓存（固定版本，离线可用）
- `data/cookies.txt` —— 可选：放这里会被自动识别（`SDL_COOKIES` 环境变量也可指定路径）
- 想更新：删掉 `bin/` 再运行即可；`SDL_BIN_URL` 环境变量可指向自定义/镜像下载地址
