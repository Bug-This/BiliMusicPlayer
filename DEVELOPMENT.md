## 开发验证

`pnpm test` 使用 Node.js 内置测试运行器检查播放逻辑。浏览器测试使用项目内的 Playwright 和独立的浏览器配置。

```sh
pnpm install --frozen-lockfile
pnpm run playwright:install
pnpm run test:import
pnpm run test:player
pnpm run test:window
pnpm run test:audio
pnpm run test:recovery
pnpm run repro:long-playlist
```

`test:import` 在隔离的扩展副本中验证收藏夹分页、分享文件、播放清单和分割。`test:player` 使用本地静音音轨和模拟视频页。`test:recovery` 通过本机 HTTP 服务模拟单条音频连接一直不返回剩余数据，验证缓冲和重连提示、断点续播和片段结束后切歌。`test:audio` 使用临时扩展副本，验证调平输出、音量记忆、两段公开音轨的媒体请求、小窗、后台连播、暂停恢复和媒体控制回调，不模拟操作系统实体按键。只有该测试副本额外使用 `webRequest`。可设置 `PW_CHANNEL=msedge` 使用本机 Edge。`repro:long-playlist` 会联网访问四个真实 B 站视频，默认检查六次播放，验证视频地址、播放状态和时间推进。截图与运行记录位于 `.playwright-artifacts/`。

联网测试使用环境变量 `TEST_BVIDS` 指定公开可播放的视频 BV 号（英文逗号分隔，音频测试至少两个，长歌单测试至少四个）。不要在仓库中保存个人歌单、账号、浏览器配置或联网测试结果。

## 公开源码包

修改 `scripts/icon.svg` 后运行 `pnpm run icons`，用项目内的 Chromium 生成工具栏与扩展管理页的 PNG 图标。

在安装了 zip 的环境中运行 `pnpm run package`。脚本按文件清单生成 `dist/BiliMusicPlayer.zip`，不递归复制工作区。新增运行时资源后需更新 `scripts/package.js`。
