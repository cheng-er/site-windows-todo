# docs/history/design/icons/第三轮

2026-10-15 第三轮图标：发起人要「颜色和背景都简约、由优美线条构成」的图标（参照 Edge、ChatGPT、Claude、UU远程）。三个方向（三向交织 / 一笔闪勾 / 双面叠合）× 线 / 面各出一版，发起人选定 **B1 勾破环**。

- **1.4.8**：墨色勾环 · 白底板，勾环外径约占底板宽 68%。
- **1.4.9**：装上后发起人反馈桌面上「像一圈大白边加一个小符号」，不像成熟图标。比较了底板颜色和勾环比例后，改为**蓝色渐变底板 · 白色勾环，约占底板宽 86%**，线条同比加粗；托盘图标和软件内标志不变（仍为墨色 / 单色）。

## 本目录索引

- [对比.html](%E5%AF%B9%E6%AF%94.html)：六个方案对比页（图片内嵌，双击即看）
- [底板改法比较.html](%E5%BA%95%E6%9D%BF%E6%94%B9%E6%B3%95%E6%AF%94%E8%BE%83.html)：1.4.8 之后的几种底板 / 勾环配色，放在模拟桌面和任务栏上与本机真实软件图标并排
- [勾环比例对比.html](%E5%8B%BE%E7%8E%AF%E6%AF%94%E4%BE%8B%E5%AF%B9%E6%AF%94.html)：勾环占底板 68% / 78% / 86% × 白 / 墨 / 蓝底板
- [定稿预览.html](%E5%AE%9A%E7%A8%BF%E9%A2%84%E8%A7%88.html)：1.4.9 定稿各尺寸、托盘三态、软件内标志
- [src](src/)：对比稿生成脚本（`icons.mjs` 几何、`tweak.mjs` 选定参数、`build.mjs` 出 PNG、`page.mjs` 拼对比页、`explore.mjs` + `variants.mjs` 并排试参数、`render.cjs` 隐藏窗口栅格化）
- [final](final/)：定稿脚本。`final.mjs` 是逐尺寸参数的事实源（应用图标、托盘、软件内标志、ico），`preview.mjs` 拼定稿预览，`v2.mjs` / `v3.mjs` 出上面两张比较页，`t149.mjs` 是 1.4.9 小尺寸取舍

定稿文件见仓库 [build/resources/icon](../../../../../build/resources/icon/)，由 `node build/make-icons.mjs` 铺到软件各处。脚本当时在仓库外的临时目录里跑：`ELECTRON` 写的是主仓库 `node_modules` 的绝对路径，`final.mjs` 输出到同级 `out/`，`preview.mjs` / `v2.mjs` / `v3.mjs` 引用的 `参照/`（本机 Edge、UU远程等软件的图标）和 `out-148/`（1.4.8 产物）没有入库；要重跑先按本机改这几处。
