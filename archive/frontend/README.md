# 某开源todo软件 — 前端部分拆解说明

> 本目录内容提取自 **某开源todo软件**（一款跨平台待办事项与时间管理应用）Windows 桌面版 v3.14.0 的前端构建产物，仅用于学习与研究。

## 一、来源与提取方式

该应用为 Electron 架构：

| 部分 | 位置 | 说明 |
|------|------|------|
| 前端（本目录） | `resources/app.asar` 内的静态资源 | Vue 单页应用，由主进程以 `app://` 协议加载 |
| 主进程（后端） | `app.asar` 内的 `background.js` + `node_modules` | 窗口管理、本地 SQLite（加密）存储、托盘、自动更新等 |

提取时按 SHA256 校验逐文件比对 asar 头部记录的完整性哈希，85 个文件全部通过。

## 二、目录结构

```
frontend/
├── index.html            主界面入口（SPA）
├── widget.html           桌面小组件入口（独立窗口）
├── favicon.ico
├── css/
│   ├── chunk-vendors.*.css   第三方库样式（element-ui、fullcalendar 等）
│   ├── chunk-common.*.css    公共业务样式
│   ├── index.*.css           主界面样式
│   └── widget.*.css          小组件样式
├── js/
│   ├── chunk-vendors.*.js    第三方依赖包（约 8.5 MB）
│   ├── chunk-common.*.js     公共业务代码
│   ├── index.*.js            主界面逻辑（约 540 KB）
│   └── widget.*.js           小组件逻辑
├── img/                  图标（41 个 svg；原 9 个 png、2 个 jpg 美术资产已移除，见下）
├── fonts/                字体（element-icons、Font Awesome solid）
└── media/                提示音与白噪音（ogg/mp3：雨声、篝火、咖啡馆等 16 个）
```

> **美术资产移除说明**：原目录中的 logo（`logo.*.png`、`logo-cover.*.png`、`favicon.ico`）、品牌插画与运营图（空状态插画、VIP 相关图、微信设置引导图等共 12 个 png/jpg/ico 文件）属于对方的美术资产，已于提取后移除。保留的 41 个 svg 为功能性 UI 图标（含 MingCute、Remix Icon 等开源图标集的图标）。JS/CSS 中对这些文件的引用会 404，属预期现象。

## 三、风格还原可行性

配色、布局、交互规格完整保留在 CSS 中，无需运行原应用即可复刻：

| 维度 | 数量 | 说明 |
|------|------|------|
| flex/grid 布局 | 455 处 | 布局结构规格 |
| :hover 态 | 481 个 | 悬停交互 |
| transition | 248 处 | 过渡动效 |
| @keyframes | 129 组 | 关键帧动画 |
| @media | 20 处 | 响应式规则 |

主色 `#11abac` + 深阶 `#008d8e`，中性色为 Element UI 默认灰阶，圆角以 4px/5px 为主。

## 三、技术栈分析（基于产物逆向）

- **框架**：Vue 2.x + Vuex（状态管理），vue-cli 构建，webpack 分包
- **UI 库**：Element UI（桌面端常见搭配）
- **功能库**：
  - Chart.js —— 统计图表
  - FullCalendar —— 日历视图
  - SortableJS / vuedraggable —— 任务拖拽排序
  - axios —— HTTP 请求
  - dayjs / moment / luxon —— 时间处理
  - pinyin-pro —— 拼音检索
  - qiniu-js —— 云端文件直传
  - html-to-image / jszip / exceljs —— 导出能力
- **与主进程通信**：渲染层通过 `window.electron` 桥接对象调用 `ipcRenderer`（bundle 中 300+ 处引用），涉及右键菜单、悬浮番茄钟等原生能力
- **资源协议**：所有静态资源通过 `app://./...` 自定义协议加载

## 四、运行说明

这是**已构建的生产产物**（minified bundle），无法直接还原出源码工程。两种查看方式：

1. 直接用浏览器打开 `index.html` 会因缺少 Electron 桥接而功能受限；
2. 如需完整体验，需配合原应用的 Electron 运行环境（本目录仅承载前端层）。
