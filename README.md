# Video Sniffer

面向 Chrome / Edge（Manifest V3）的网页视频嗅探与下载扩展，支持：

- **双通道嗅探**：通过 `webRequest` 拦截网页视频网络响应，并由 Content Script 补充扫描页面 `<video>` / `<source>` 标签。
- **直链视频一键下载**：支持 MP4 / WebM / MOV / MKV 等格式，自动解析 `206 Partial Content` 真实总大小，并通过临时 `declarativeNetRequest` 规则携带原页面 `Referer` / `Origin` 与浏览器登录态。
- **HLS（`.m3u8`）完整下载引擎**：
  - 自动解析 Master Playlist 多清晰度列表、时长、分片数、加密状态与直播流标记（无 `#EXT-X-ENDLIST` 时标注「直播」并提供 `ffmpeg` 录制命令）。
  - 支持并发拉取（默认 6 并发）、Web Crypto **AES-128** 解密、fMP4（`#EXT-X-MAP`）直拼、暂停/继续/取消、自动重试 3 次，失败后可选择「重试失败分片」或「跳过坏分片并合并」。
  - 默认通过 `mux.js` 将 MPEG-TS 无损重封装为 `.mp4`（遇到非标准流自动降级导出 `.ts`，也可在下载前手动切换格式）。
- **全局常驻侧边栏（Side Panel）**：点击工具栏图标打开，切换标签页时下载任务不中断，图标角标实时显示当前页有效视频数。

## 开发与构建

```bash
pnpm install
pnpm run build
```

构建产物位于 `.output/chrome-mv3/`。

### 在 Chrome / Edge 中加载

1. 打开 `chrome://extensions`（或 `edge://extensions`），开启右上角「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `.output/chrome-mv3` 目录。
3. 打开含视频的网页，点击工具栏 **Video Sniffer** 图标打开侧边栏即可查看并下载。

## 测试与本地验收

```bash
# 运行单元测试（含真实 ffmpeg 生成 TS 流 + mux.js 转封装 + ffprobe 校验）
pnpm run test

# 类型检查与代码规范检查
pnpm run typecheck
pnpm run lint

# 启动本地验收测试页（需本机已安装 ffmpeg）
pnpm run test:fixture
```

启动 `pnpm run test:fixture` 后在浏览器访问 `http://127.0.0.1:4173/`，可一站式验证：

1. 普通直链 MP4（支持 206 Range）
2. `Referer` 防盗链保护的直链 MP4
3. 多清晰度 HLS（720p + 360p Master `.m3u8`）
4. AES-128 加密 + `Referer` 校验的 HLS
5. 直播流检测与 `ffmpeg` 录制命令生成

## 边界说明

- 仅支持公开或已登录浏览器可见的非 DRM 视频流（含标准 AES-128 加密 HLS），不支持绕过或破解 Widevine / FairPlay 等 DRM 加密内容。
- 若遇到独立音轨的 HLS 播放列表，卡片会给出提示，建议直接复制自带 `Referer` 的 `ffmpeg` 命令在本地合并。
