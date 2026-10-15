# docs/history/design/icons/第三轮

2026-10-15 第三轮图标：发起人要「颜色和背景都简约、由优美线条构成」的图标（参照 Edge、ChatGPT、Claude、UU远程）。三个方向（三向交织 / 一笔闪勾 / 双面叠合）× 线 / 面各出一版，发起人选定 **B1 勾破环 · 墨色白底板**，1.4.8 起替换「日食光环」。

## 本目录索引

- [对比.html](%E5%AF%B9%E6%AF%94.html)：六个方案对比页（图片内嵌，双击即看）
- [定稿预览.html](%E5%AE%9A%E7%A8%BF%E9%A2%84%E8%A7%88.html)：定稿各尺寸、托盘三态、软件内标志
- [src](src/)：对比稿生成脚本（`icons.mjs` 几何、`tweak.mjs` 选定参数、`build.mjs` 出 PNG、`page.mjs` 拼对比页、`explore.mjs` + `variants.mjs` 并排试参数、`render.cjs` 隐藏窗口栅格化）
- [final](final/)：定稿生成脚本（`final.mjs` 逐尺寸参数、托盘、软件内标志、ico；`preview.mjs` 拼定稿预览）

定稿文件见仓库 [build/resources/icon](../../../../../build/resources/icon/)，由 `node build/make-icons.mjs` 铺到软件各处。脚本当时在仓库外的临时目录里跑：`ELECTRON` 写的是主仓库 `node_modules` 的绝对路径，`final.mjs` 输出到同级 `out/`，`preview.mjs` 引用的 `参照/`（本机 Edge、UU远程 图标）没有入库；要重跑先按本机改这几处。
