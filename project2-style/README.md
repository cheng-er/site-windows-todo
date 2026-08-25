# 已开源todo项目2 — 风格规范提取

> 提取自 **已开源todo项目2** 的 Windows 桌面版。按要求只保留配色、布局、交互三部分，不含业务代码、HTML、图片等其余内容。

## 一、来源与提取方式

该应用的桌面端是 Electron 空壳（本地 asar 仅含主进程与 preload 脚本），界面实际从远程 Web 端加载。因此前端样式不在安装目录，而是从本机 Chromium HTTP 缓存（`%APPDATA%\Todoist\Cache`）中恢复：

1. 缓存为 blockfile 后端的 `f_*` 外部文件，响应体经 zstd 压缩；
2. 逐文件解压后按内容特征识别出 4 个纯 CSS 文件（约 53 万字符），即 Web 端全部样式产物；
3. 未提取任何图片、字体二进制、JS 业务代码。

## 二、交付物

```
project2-style/
├── README.md            本文档
└── raw-css/             提取的 4 个样式文件
    ├── 000001.css       设计令牌表（:root 变量定义，主题体系入口）
    ├── 000002.css       字体声明（Ubuntu 家族）+ 基础层样式
    ├── 00000c.css       公共组件样式（spinner 等）
    └── 000012.css       组件样式（CSS Modules 哈希类名，引用令牌）
```

## 三、配色体系

**核心色板**：

| 用途 | 值 |
|------|-----|
| 品牌/强调红 | `#dc4c3e`（主按钮深阶 `#d33322`）|
| 主文字 | `#202020` |
| 次级文字 | `#666` / `#999` / `#4d4d4d` |
| 背景分层 | 白 → `#fcfaf8` → `#f8f5f2`（暖白三级递进）|
| 分隔线 | `#eee` |
| 成功绿 | `#058527`；链接蓝 `#246fe0` |

**令牌架构**：2076 个 CSS 自定义属性，命名空间化（`--product-library-<类别>-<语义>-<状态>`，如 `actionable-destructive-idle-fill`）。语义维度包括 actionable / background(base|grouped|raised) / display-accent / divider / info-attention 等。

**多主题**：CSS 内置 15 套主题类（`.theme_light/dark/todoist/noir/tangerine/neutral/sunflower/clover/blueberry/sky/amethyst/graphite/gold/pink/royal_blue`），通过切换根类整组覆盖变量实现换肤。另有 Windows 平台专属滚动条样式（11px 宽、`scrollbar-color` 变量化）。

## 四、排版与间距刻度

一套自洽的刻度系统（`--reactist-*` 命名空间）：

```
字号: caption 12 / copy 13 / body 14 / subtitle 16 / header 20 / 24 / 32 px
间距: xsmall 4 / small 8 / medium 12 / large 16 / xlarge 24 / xxlarge 32 px
圆角: small 5px / large 10px（头像类 50%；遗留组件散布 3px）
按钮: 小(caption字+8px距) / 中(copy+12px) / 大(body+16px)
```

正文以 13–14px 为主流（高频 font-size：14px ×35、13px ×26、12px ×22），信息密度偏高。

## 五、布局特征

- flex/grid 容器 249 处，grid-template 36 处（任务列表、看板列）
- `position: sticky/fixed` 27 处（吸顶工具栏、悬浮按钮）
- 响应式断点 @media 90 处
- 组件级布局全部引用间距/圆角令牌而非硬编码

## 六、交互规格

| 维度 | 数量 | 说明 |
|------|------|------|
| :hover 态 | 437 | 覆盖几乎所有可点元素 |
| transition | 95 | 状态过渡（颜色/阴影/位移为主，时长 100–300ms 档位）|
| @keyframes | 33 | 加载 spinner、进度环、滑入动画 |
| overlay 遮罩 | `rgba(0,0,0,.4)` | 弹窗/抽屉统一遮罩 |

## 七、复刻要点

1. 直接把 `000001.css` 的 `:root` 令牌块抄作设计基础，改前缀即可获得完整换肤能力；
2. 该项目视觉语言 = 暖白背景分层 + 单一品牌红点缀 + 小号紧凑文字 + 5/10px 圆角 + 轻量过渡；
3. 与"某开源todo软件"（青色系 #11abac、Element UI 灰阶、4px 圆角、Vue2）对比：两者信息密度相近，但本项目色彩更克制、留白更细膻、动效更轻。
