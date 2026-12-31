<div align="center">

<img src="docs/assets/icon.png" alt="BGM Studio" width="76" height="76" />

# 自动配背景音乐工作台 · BGM Studio

**剧情走到哪，音乐就跟到哪。**  
面向短剧剪辑与批量后期的 **Windows 纯本地离线配乐工作台**（C# / .NET 9 + Avalonia UI 11）。  
拖入整季短剧和纯音乐曲库，自动听台词、认换场、挑纯音乐、压人声，一键批量输出成片。

<p>
  <a href="https://crazyzhang277.github.io/short-drama-bgm/"><strong>🌐 官方网站</strong></a> ·
  <a href="https://github.com/crazyzhang277/short-drama-bgm/releases/latest"><strong>⬇️ 下载 Windows 安装包</strong></a> ·
  <a href="https://github.com/crazyzhang277/short-drama-bgm/releases"><strong>📋 版本与更新日志</strong></a>
</p>

</div>

---

![工作台主界面（博朗云母浅色）](docs/images/main.png)

![多轨时间轴与审阅（达芬奇石墨暗色）](docs/images/timeline-dark.png)

---

## 核心亮点

- **按剧情自动选曲**：内置多语种句向量模型（`MiniLM-L12-v2 INT8`），读懂反转、施压、打脸、虐心与温情桥段，支持 20 细分类情绪匹配。
- **换场自动切歌**：融合视觉新颖度（免疫 ABAB 正反打误切）、黑白场、叠化与对白气口四维判断，真正换场景才切音乐，并自动跳过前奏静音。
- **只用纯音乐**：内置通用人声检测（`RMVPE-ONNX INT8 + Silero VAD v6`），自动拦截带歌词、说唱、哼唱的曲目，不和角色台词打架。
- **自适应响度与人声避让**：默认按原片响度自动平衡音量；可选开启“说话自动压低音乐”，有人开口音乐自动退后，说完平滑恢复。
- **0 元网页 AI 协同**：一键导出整批剧集的精简剧情包，直接粘贴给网页版 DeepSeek / 豆包 / Kimi / Gemini 生成导演级 JSON 配乐方案，回填即可整批渲染。
- **原生轻量 · 完全离线**：基于 **C# / .NET 9 + Avalonia UI 11（Skia GPU 渲染）** 重写，告别 Electron 内存占用；安装包已内置全部运行环境与 3 套离线 AI 模型，断网可用，素材不出本机。

---

## 三步上手

1. **下载安装**：前往 [**官方网站**](https://crazyzhang277.github.io/short-drama-bgm/) 或 [**GitHub Releases**](https://github.com/crazyzhang277/short-drama-bgm/releases/latest) 下载最新的 `short-drama-bgm-setup-<版本>.exe` 双击安装。
   - *首次运行若遇到“Windows 已保护你的电脑”，点击 **更多信息 → 仍要运行** 即可（开源未购商业证书签名）。*
   - *旧版升级：直接在旧版 **关于** 页点击检查更新，或下载新安装包覆盖安装，自动清理旧版残留并保留全部配置与作品。*
2. **拖入素材**：在 **工作台** 右侧选择或拖入 **视频**（整季文件夹或单集）、**BGM 曲库** 与 **输出目录**。
3. **开始配乐**：点击 **开始自动配乐**；完成后可在 **时间轴** 查看多轨配乐分段与画面预览，或在 **对白本** 点击台词直达对应秒数。

> **支持格式**  
> 视频：`.mp4` `.mov` `.mkv` `.webm` `.avi` `.m4v`  
> 音频：`.wav` `.mp3` `.m4a` `.aac` `.flac` `.ogg` `.opus`  
> 输出：按需选择 **成片视频**（默认）、**纯 BGM 音频** 或 **成片 + 音频**。

---

## 曲库与外置字幕格式

### 1. BGM 曲库目录
将纯音乐按情绪放入子文件夹即可（未分类的根目录音频会自动归入默认池）：

```text
BGM/
├── 01_紧张悬疑/
├── 07_冲突爆发/
├── 12_温情收尾/
└── 默认/
```

### 2. 外置字幕 JSON（可选）
若已有现成时间轴字幕，可在视频旁放置同名 `.json`（如 `EP01.json`），软件将直接复用而无需重复语音转录：

```json
{
  "segments": [
    { "start": 3.2, "end": 11.8, "text": "你以为签了这份协议，就能把林家踩在脚下？" }
  ]
}
```

---

## 项目结构

```text
native-ui-cs/        # C# / .NET 9 + Avalonia UI 11 原生桌面端（6 大视图、Skia 时间轴、LibVLC 预览、在线更新）
desktop/backend/     # 无头 Node.js 批处理调度与 stdio JSON-RPC 2.0 本地桥接（零网络端口暴露）
src/                 # 媒体探测、四维转场检测、语义选曲、纯音乐筛查与 FFmpeg 混音核心引擎
tools/               # Python 离线 AI 侧车（Whisper / RMVPE / MiniLM）与 Windows NSIS 打包脚本
docs/                # 官方网站静态源码（GitHub Pages，实时对接 GitHub Releases 下载接口）
test/                # 后端与 RPC 桥接单元测试（node --test，零第三方 npm 依赖）
```

---

## 从源码开发与打包

环境要求：**Windows 10 / 11 (x64)**、**.NET 9 SDK**、**Node.js >= 22.12**、系统或内置 `ffmpeg` / `ffprobe`（重新编译 AI 侧车另需 Python 3.11+）。

```powershell
# 1. 运行全套单元测试（零 npm 依赖）
npm test

# 2. 启动原生桌面工作台（开发模式）
dotnet run --project native-ui-cs/BgmStudio.csproj

# 3. 命令行无界面批处理
node src/cli.js --videos "E:\Episodes" --music "D:\BGM" --output "E:\Output" --transcribe

# 4. 构建零依赖 Windows 安装包（输出至 release/）
npm run dist:win
```

---

## 开源许可

本项目原创代码基于 [MIT License](LICENSE) 开源；内置离线模型与第三方开源组件许可详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `licenses/`。
