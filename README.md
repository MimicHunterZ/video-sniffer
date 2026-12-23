# Video Sniffer

[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-2563eb?style=flat-square)](#快速开始)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square&logo=typescript&logoColor=white)](#项目结构)
[![WXT](https://img.shields.io/badge/WXT-0.20-16a34a?style=flat-square)](#项目结构)
[![Vitest](https://img.shields.io/badge/Tests-Vitest-6e9f18?style=flat-square)](#开发与测试)

基于 **WXT + React 19 + TypeScript + Biome + Vitest** 构建的 Chromium Manifest V3 视频嗅探与下载扩展。打开任意网页即可自动捕获直链视频与 HLS（`.m3u8`）流媒体，在浏览器侧边栏（Side Panel）中完成多清晰度选择、AES-128 解密、无损转封装 `.mp4` 并一键落盘。

---

## 核心特性

- **双通道实时嗅探**：
  - `webRequest.onHeadersReceived` 自动捕获视频网络请求（MP4 / WebM / MOV / M4V / MKV / FLV / OGV / M3U8），优先解析 `206 Partial Content` 的 `Content-Range` 获取完整文件体积。
  - Content Script 补充扫描主页面及 `iframe` 内的 `<video>` / `<source>` 标签，自动过滤不可直接下载的 `blob:` 源与非视频 TypeScript `.ts` 源码误报。
  - 默认隐藏零散 `.ts` / `.m4s` 分片及 `<100 KB` 小文件（支持一键展开全部），扩展图标角标实时显示当前标签页有效视频数量。
- **完整的 HLS（`.m3u8`）下载与封装引擎**：
  - 自动拉取并解析 Master Playlist 多清晰度列表、总时长、分片数、加密类型与直播状态。
  - 支持并发拉取（默认 6 并发，可在设置中调整 1–16）、Web Crypto **AES-128** 解密（兼容显式 IV 与 RFC 8216 默认序列号 IV）、fMP4（`#EXT-X-MAP`）直拼与 `#EXT-X-BYTERANGE` 分片读取。
  - 默认通过轻量 JS 转封装器 `mux.js` 将 MPEG-TS 无损重封装为 `.mp4`（不重新编码，macOS QuickTime 与主流播放器直接播放）；遇到非标准编码自动降级导出 `.ts`，也可在下载前手动切换 `.mp4` / `.ts`。
  - 自动识别直播流（无 `#EXT-X-ENDLIST`），标注「直播」并提供一键复制带 `Referer` 的 `ffmpeg` 录制命令。
- **防盗链与登录态透明兼容**：
  - 复用浏览器登录态（`credentials: "include"` 与浏览器下载管理器 Cookie）。
  - 下载前通过 `declarativeNetRequest` 注册临时会话规则，仅对扩展自身发起的请求（`tabIds: [-1]`）注入原页面 `Referer` 与 `Origin`，任务完成后立即清理，不影响正常网页浏览。
- **全局常驻侧边栏体验**：
  - 点击工具栏图标即可打开 Chrome Side Panel；切换标签页时上部切至当前页视频，下部跨页保留运行中的下载任务。
  - 支持暂停 / 继续 / 取消、单分片自动重试 3 次；仍失败时进入人工干预态，可选择「重试失败分片」或「跳过坏分片强行合并」。
  - 存在进行中任务时，关闭侧边栏前触发离开提示；自动适配系统浅色 / 深色主题。

---

## 工作原理

```mermaid
flowchart LR
  Page["网页 DOM / 网络请求"] -->|webRequest & Content Script| BG["Background Service Worker"]
  BG -->|Session 持久化 & 角标计数| SP["Chrome Side Panel"]
  BG -.->|临时 DNR Referer/Origin 规则| Net["视频源 / CDN"]
  SP -->|1. 解析 Master/Media M3U8| Net
  Net -->|2. 并发拉取分片 / AES-128 Key| SP
  SP -->|3. WebCrypto 解密 + mux.js 转封装| DL["chrome.downloads 保存落盘"]
```

- **清理策略**：仅在主帧发生整页导航或刷新（`webNavigation.onCommitted`, `frameId === 0`）时清空当前标签页嗅探记录；SPA 单页路由切换保留历史，同时提供一键手动清空与重新扫描。

---

## 快速开始

### 1. 环境要求

- Node.js `>= 20`
- `pnpm`
- （可选）本机安装 `ffmpeg` / `ffprobe`，用于运行端到端转封装测试和本地验收测试页

### 2. 安装与构建

```bash
git clone git@github.com:MimicHunterZ/video-sniffer.git
cd video-sniffer
pnpm install
pnpm run build
```

生产构建产物会输出到 `.output/chrome-mv3/`。

### 3. 加载到 Chrome / Edge

1. 打开浏览器扩展管理页：`chrome://extensions`（Edge 为 `edge://extensions`）。
2. 开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本项目的 `.output/chrome-mv3` 目录。
   - **macOS 提示**：以 `.` 开头的目录默认隐藏，在文件选择窗口按 **`Cmd + Shift + .`** 即可显示 `.output`，或按 **`Cmd + Shift + G`** 直接粘贴路径。
4. 打开任意含视频的网页，点击工具栏 **Video Sniffer** 图标打开侧边栏即可使用。

---

## 本地一键验收

项目内置了一个本地测试页脚本（首次运行会自动用本机 `ffmpeg` 生成真实测试流并缓存在 `.fixture-cache/`）：

```bash
pnpm run test:fixture
```

启动后在浏览器访问 `http://127.0.0.1:4173/`，打开 **Video Sniffer** 侧边栏即可一站式测试以下 5 类场景：

1. **普通直链 MP4**：支持 `206 Partial Content` 分段响应与真实总大小解析。
2. **`Referer` 防盗链 MP4**：无合法 `Referer` 返回 `403`，验证临时 DNR 请求头规则。
3. **多清晰度 HLS**：包含 `720p` 与 `360p` 的 Master `.m3u8`，验证清晰度切换与 MP4 转封装。
4. **AES-128 加密 + `Referer` 校验 HLS**：拉取密钥与分片均校验 `Referer`，验证解密 + 转封装完整链路。
5. **直播流模拟**：不含 `#EXT-X-ENDLIST`，验证直播标记与一键复制 `ffmpeg` 录制命令。

---

## 开发与测试

```bash
pnpm run dev           # 启动 WXT 开发模式（热重载）
pnpm run build         # 构建 chrome-mv3 生产包
pnpm run zip           # 打包扩展 zip
pnpm run typecheck     # TypeScript 严格模式检查
pnpm run lint          # Biome 代码规范检查
pnpm run format        # Biome 自动格式化
pnpm run test          # 运行 Vitest 单元测试（含 ffmpeg + mux.js + ffprobe 端到端校验）
pnpm run test:fixture  # 启动本地 5 场景验收测试页
```

---

## 项目结构

```text
video-sniffer/
├── public/icons/                     # 扩展图标 (16 / 48 / 128)
├── scripts/
│   ├── fixture-server.ts             # 本地 5 场景验收测试服务器
│   └── generate-icons.mjs            # PNG 图标生成脚本
├── src/
│   ├── entrypoints/
│   │   ├── background.ts             # webRequest 嗅探、Session 状态、角标、DNR 规则调度
│   │   ├── content.ts                # DOM <video>/<source> 扫描器
│   │   └── sidepanel/                # 全局侧边栏 React UI 与下载任务管理
│   └── lib/
│       ├── sniffer-rules.ts          # 媒体类型识别、Content-Range 解析、去重与过滤
│       ├── m3u8-parser.ts            # RFC 8216 Master/Media M3U8 解析器
│       ├── hls-downloader.ts         # 并发下载、重试、暂停/恢复、AES-128 解密控制器
│       ├── hls-transmuxer.ts         # 基于 mux.js 的 TS -> MP4 无损重封装
│       ├── dnr-headers.ts            # declarativeNetRequest 临时会话头管理
│       ├── format.ts                 # 文件名清理、格式化与 ffmpeg 命令生成
│       └── settings.ts               # 用户设置持久化
└── tests/                            # Vitest 单元与端到端测试
```

---

## 权限说明与隐私

本扩展 **100% 在本地浏览器运行**，不包含任何统计埋点、广告或向第三方服务器上传数据的行为。申请的 Manifest V3 权限均用于核心功能：

| 权限 | 用途 |
| --- | --- |
| `<all_urls>` / `webRequest` | 嗅探用户访问网页中的视频网络响应头与媒体地址，并在侧边栏跨源拉取 `.m3u8` 与分片 |
| `declarativeNetRequest` | 仅对扩展自身发起的下载请求（`tabIds: [-1]`）临时附加原页面 `Referer` / `Origin` |
| `downloads` | 将直链视频或合并后的 `.mp4` / `.ts` 保存到浏览器默认下载目录 |
| `sidePanel` / `tabs` / `webNavigation` | 管理全局侧边栏、按标签页隔离嗅探列表并在整页导航时自动清理 |
| `scripting` | 在已打开标签页中按需触发一次 DOM `<video>` 补扫 |
| `storage` | 保存用户并发数/过滤阈值设置，并在 Service Worker 休眠后保留当前会话嗅探结果 |

---

## 已知边界与合规说明

- **不支持 DRM 破解**：仅面向公开或用户已登录浏览器正常可播放的非 DRM 媒体流（含标准 AES-128 HLS），不支持也不提供绕过 Widevine / FairPlay 等 DRM 保护的能力。
- **独立音轨 HLS**：部分流媒体将视频与音频拆分为独立播放列表（`#EXT-X-MEDIA:TYPE=AUDIO`）。检测到此类声明时卡片会给出提示，建议直接点击「ffmpeg」复制带 `Referer` 的命令在本地无损合流。
- 请仅将本工具用于个人合法授权或自有内容的离线备份，遵守目标网站服务条款及相关版权法律法规。
