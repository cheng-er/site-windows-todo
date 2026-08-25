# 工程记录

三类事项（问题 · 待办 · 记录）的桌面 to-do，与手机端闪记 App 双向同步。
Electron ＋ React ＋ TypeScript，**main 进程是唯一写者**。

> 范围与阶段：[`设计/00-总体规划.md`](设计/00-总体规划.md)
> 架构设计参照：[`设计/01-架构-进程分工与传输壳.md`](设计/01-架构-进程分工与传输壳.md)
> 界面与交互的事实源**是跑着的代码本身**，不是文档。

## 跑起来

```bash
npm install
npm run dev          # vite dev server + Electron，main 改动自动重启
```

| 命令 | 干什么 |
| --- | --- |
| `npm run dev` | 开发态。renderer 走 vite HMR，main/preload 改了自动重启 Electron |
| `npm run typecheck` | 三个项目分别过一遍 `tsc --noEmit` |
| `npm run build` | typecheck ＋ esbuild（main/preload）＋ vite build（renderer） |
| `npm run pack` | 打成免安装目录（`release/win-unpacked/`），验打包态用 |
| `npm run dist` | 打 NSIS 安装包 |
| `npm run db:import <旧库> <新库>` | 老库一次性导入 |
| `npm run db:verify <旧库> <新库>` | 新老库对拍，阶段 1 的出口验收 |

## 目录

```
core/    业务与数据。**不依赖 Electron**，可用系统 Node 单独跑
  src/       db 适配层、自检、（1b 起）domain / service / RPC 契约
  schema/    建库 DDL —— 新库 schema 的事实源
  import/    一次性导入器 ＋ 对拍脚本
main/    Electron 主进程 ＋ preload。**只做壳，不放业务**
app/     renderer（React）。界面与设计令牌的事实源
build/   构建脚本（esbuild / dev 启动器）
设计/    规划与架构文档
```

三个 `tsconfig.json`（core / main / app）刻意分开，**边界是靠 `types` 划的**：
`core/tsconfig.json` 里没有 electron，谁在 `core/` 里 `import 'electron'`，`tsc` 当场报错。

## 两条一直有效的红线

1. **单写者**：只有 main 持数据库句柄，只有 main 写云盘。
   `app.requestSingleInstanceLock()` ＋ 句柄不外传，靠架构保证，不靠纪律。
2. **所有时间戳、id、版本戳只由 main 铸造。**
   `statusUpdatedAtMs` 是协议的字段级 LWW 版本戳，renderer 铸出来的只能用于乐观显示，
   落库值一律以 main 返回 / 广播的为准。

## 数据库

`node:sqlite`（Node 内置），**零第三方原生 addon**——没有 `electron-rebuild`，换机器直接构建。
全项目只有 [`core/src/db.ts`](core/src/db.ts) 一处 `import 'node:sqlite'`，
万一要换回 `better-sqlite3`，改那一个文件。

每次启动跑一遍自检（[`core/src/selfcheck.ts`](core/src/selfcheck.ts)），
结果写 `<userData>/startup-check.json`——打包后是 GUI 程序看不到 stdout，那个文件是唯一出口。
