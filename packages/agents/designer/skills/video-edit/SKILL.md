---
name: video-edit
uiName: 视频编辑工作流
description: 帧序列合成视频、格式转换、压缩与 PDF 合成工作流
---

触发条件：用户提到"做一个视频""把这些图片做成动态视频""把 mp4 转成 webm""合成 PDF""把几张图做成 PDF"时加载。

执行要点：

1. **依赖按需安装**：video_generate / video_transcode 依赖 ffmpeg（~90 MB）。第一步先 `ensure_binary({name:"ffmpeg", action:"check"})`：
   - 已安装 → 直接继续
   - 未安装 → **先告诉用户体积**（例如"需要下载约 90 MB 的 ffmpeg"），再调用 install；不要静默安装
   - 只读盘点 / 纯 PDF 合成场景 → 不需要装，跳过检查
2. **帧文件命名**：video_generate 的 framesDir 下必须是纯数字序号文件名（0001.png、0002.png ...）。如果现有图片命名不是纯数字，先批量重命名再合成。ffmpeg 用 `%0Nd` 模式匹配套，非纯数字会全部忽略。
3. **video_generate 参数**：
   - fps 默认 30；通常 24（电影感）或 60（游戏 / 运动）是合理的偏移
   - width 和 height 必须同时传；不传则沿用帧图片原始尺寸
   - audio 背景音频自动循环至视频长度；视频更短时自动截断
   - 输出默认 output.mp4，建议给有语义的名字如 intro.mp4
4. **video_transcode 参数**：
   - width/height 同时传，不改就省略
   - format: 'mp4'（libx264+aac）或 'webm'（libvpx+vorbis）
   - bitrate 如 "2M"、"500k"；不传用原码率
   - fps 不传保留原帧率
5. **pdf_compose 两种用法**：
   - `images: ["a.png", "b.jpg"]` — 每图占一页 A4，自动按比例缩放居中
   - `merge: ["report.pdf", "appendix.pdf"]` — 按顺序合并；可与 images 同时传，合并先执行再追加图片页
   - 纯 JS，不依赖外部二进制，直接可用
6. **产物落盘**：所有产出物自动上报为"本轮产出"，UI 会展示；对话里也会返回绝对路径，后续引用直接用 path。
