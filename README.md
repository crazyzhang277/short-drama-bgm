# 自动配背景音乐工作台（BGM Studio）

面向短剧剪辑与批量后期制作的**纯本地离线 Windows 原生桌面工作台**（C# / .NET 9 + Avalonia UI 11，无 Electron 依赖）。选择视频、纯音乐曲库与输出目录，即可自动完成语音转录、剧情语义匹配、四维转场识别、人声压低混音并批量输出成片。

![工作台主界面（浅色）](docs/images/main.png)

![多轨时间轴与审阅（暗色）](docs/images/timeline-dark.png)

---

## 核心特性

- **原生轻量桌面体验**：基于 **C# / .NET 9 + Avalonia UI 11（Skia GPU 渲染）** 构建，告别 Electron/Chromium 内存占用；默认博朗云母中性浅灰，支持一键切换达芬奇中性石墨暗色。
- **零环境依赖离线运行**：Windows 安装包已自包含 .NET 9 运行时、LibVLC 播放器、便携 Node.js 后端、FFmpeg 与全部本地 AI 模型，普通电脑下载安装即用，不上传任何视频或字幕。
- **三套内置离线 AI 引擎**：
  - **Whisper (`faster-whisper-small`)**：本地词级/句级语音转录与对白时间戳定位。
  - **通用纯音乐人声检测 (`RMVPE-ONNX INT8 + Silero VAD v6`)**：自动识别并拦截含歌声、说唱、哼唱的曲目，支持试听与人工复核标记。
  - **多语种轻量句向量 (`MiniLM-L12-v2 INT8`)**：纯 CPU 语义理解短剧反转、对峙、冲突与温情桥段，支持 20 细分类情绪匹配。
- **四维转场识别与专业混音**：融合 ABAB 正反打免疫视觉新颖度、黑/白场检测、叠化与对白气口，精准识别真实场景切换；支持原片 EBU R128 响度自适应、1.8kHz 人声避让 EQ 与智能音乐入点（Smart Cue-In）。
- **0 元免费网页 AI 协同**：在 **AI 协同** 页面一键导出整批精简剧情包，贴给网页版 DeepSeek / 豆包 / Kimi / Gemini 获取导演级 JSON 配乐方案后回填渲染。
- **多轨 GPU 时间轴与对白审阅**：内置 Skia 自绘多轨时间轴（对白轨 / 情绪配乐轨 / 避让轨 / 转场标记 / 可拖拽播放头）与圆角 LibVLC 预览监视器，支持点击对白直接跳转画面。
- **旧版平滑升级**：兼容 v0.3 / v0.4 旧版客户端在线检查更新与直接覆盖安装，自动清理旧版 Electron 残留并保留本机配置与输出作品。

---

## 快速上手（Windows 安装版）

1. 前往 [GitHub Releases](https://github.com/crazyzhang277/short-drama-bgm/releases/latest) 下载最新的 `short-drama-bgm-setup-<版本>.exe` 并安装（如已安装旧版，直接在旧版 **关于** 页面点击检查更新即可下载覆盖安装）。
2. 在 **工作台** 右侧依次选择或直接拖入：
   - **视频**：整季剧集文件夹或单个视频（支持 `.mp4`、`.mov`、`.mkv`、`.webm`、`.avi`、`.m4v`）。
   - **BGM 曲库**：按情绪子目录整理的纯音乐文件夹。
   - **输出目录**：成片与工程文件保存位置。
3. 点击 **开始自动配乐**；完成后可在 **时间轴** / **对白本** 页面审阅预览。

---

## BGM 曲库与外置字幕格式

### BGM 曲库目录
支持按情绪大类或 20 细分类子目录整理（支持 `.wav`、`.mp3`、`.m4a`、`.aac`、`.flac`、`.ogg`、`.opus`），根目录音频自动归为默认池：

```text
BGM/
  01_紧张悬疑/
  07_冲突爆发/
  12_温情收尾/
  默认/
```

### 外置字幕 JSON（可选）
如需直接复用已有字幕而非本地转录，放入与视频同名的 `.json` 文件（如 `EP01.json`）：

```json
{
  "segments": [
    { "start": 3.2, "end": 11.8, "text": "你以为今天签下这份协议，就能把林家彻底踩在脚下？" }
  ]
}
```

---

## 项目架构

```text
native-ui-cs/            # C# / .NET 9 + Avalonia UI 11 原生客户端（6 视图、Skia 时间轴、LibVLC 播放器、更新器）
desktop/backend/         # 无头 Node.js 调度服务与 stdio JSON-RPC 2.0 桥接（rpc-bridge.js）
src/                     # 核心媒体分析、转场检测、语义匹配、纯音乐筛查与 FFmpeg 混音引擎
tools/                   # Python AI 侧车脚本（Whisper / RMVPE / MiniLM）与 Windows NSIS 打包脚本
test/                    # 后端与 RPC 桥接单元测试（node --test）
```

---

## 从源码运行与构建

环境要求：**Windows 10/11 (x64)**、**.NET 9 SDK**、**Node.js >= 22.12.0**、**Python 3.11+**（仅重新打包 AI 侧车时需要）及 `ffmpeg` / `ffprobe`。

### 本地开发与测试
```powershell
npm test                                       # 运行全套后端与 RPC 单元测试（零 npm 依赖）
dotnet run --project native-ui-cs/BgmStudio.csproj  # 启动原生 Avalonia 桌面工作台
```

### 命令行批处理
```powershell
node src/cli.js --videos "E:\Episodes" --music "D:\BGM" --output "E:\Output" --transcribe
```

### 构建独立 Windows 安装包
```powershell
# 如需首次生成 Python AI 侧车：
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-build.txt

# 一键发布自包含 .NET 9 + 离线模型 + NSIS 安装包与 latest.yml
npm run dist:win
```

产物输出至 `release/`，包含 `short-drama-bgm-setup-<版本>.exe`、`latest.yml` 与 `native-unpacked/` 免安装目录。

---

## 开源许可

本项目原创代码采用 [MIT License](LICENSE)，内置模型来源与第三方开源组件声明详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `licenses/`。
