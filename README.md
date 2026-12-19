# av-downloader skill

独立运行的音视频下载 skill：从 YouTube / B站 / 网易云音乐 / 抖音等 1000+ 站点下载音频或视频
（MP3 / WAV / MP4），支持按分秒裁剪片段。不依赖网页服务、不依赖系统 Python/Node。

## 安装

把本仓库放到某个 agent 的 skills 目录（例如 `~/.workbuddy/skills/av-downloader`），
或直接 `git clone` 到该位置即可。首次运行会自动把运行组件（yt-dlp / ffmpeg / node / bgutil，
约 80MB）下载到 `bin/`，之后完全本地可用。

```bash
sdl.cmd <url>                          # MP3（默认）
sdl.cmd <url> -f mp4 --clip 1:00-1:15  # MP4 片段
sdl.cmd --info <url>                   # 只看信息
sdl.cmd --status                       # 环境自检
sdl.cmd --cookies-login                # 弹独立浏览器窗口登录一次，导出 YouTube cookies
```

详见 [SKILL.md](SKILL.md)。

## 组成

- `sdl.cmd` —— Windows 入口（无 `bin/` 时会先跑 `scripts/bootstrap.ps1`）
- `scripts/sdl.mjs` —— 编排脚本（参数 / 代理 / cookies / 调 yt-dlp / JSON 输出）
- `scripts/bootstrap.ps1` —— 从本仓库 Release `skill-bin-v1` 下载运行组件
- `bin/`、`cache/`、`data/` 不纳入 git（首次运行生成）

运行组件：yt-dlp 2026.12.12（独立 exe）+ ffmpeg 7.1 essentials + node v22.22.2 + bgutil 2.0.2（PO Token）+ EJS 挑战缓存。
