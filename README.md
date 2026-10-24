# 闪记

闪记是一款 Windows 桌面事项管理工具，用问题、待办、记录组织工程与日常工作，并通过 WebDAV 与手机端闪记同步。

[English](README.en.md) · 版本见[变更日志](CHANGELOG.md) · Windows x64

## 主要功能

- 全部事项：今天（默认页）、待办、全部、问题、记录；待办是可排序、可分组、能在格子里直接改的表格；支持工程 / 日常归属切换、安排日、截止日与延期说明。
- 笔记：会议纪要、感悟、读书笔记三种内置模板，Markdown 编辑与预览、自动保存、按模板带字段；模板可在设置里复制和修改（存成本机 Markdown 文件）；会议纪要里的任务行可以一键拆成待办并互相关联；删除的笔记进回收站，30 天内可恢复。
- 工程：事项和笔记都可以挂到工程上，按工程查看；工程与笔记只在这台电脑上，不同步到手机。
- 本机 AI 工具接入：通过 MCP 让 Claude Code、Codex 查看和修改事项、读写笔记、拆出待办、看照片、记住你的偏好（记忆存成本机 Markdown 文件）；默认关闭，只限本机，每次写入可撤销；没有删除功能，唯一的例外是撤销 AI 自己新建、没人改过、也没被笔记关联的事项会把它移除。
- 全文搜索（同时找事项和笔记）、通用筛选、步骤、重复待办和照片查看。
- 提醒卡片、稍后提醒、启动补提醒；系统通知作为附加提示。日期默认北京时间，可在常规设置中改为跟随本机。
- 桌面组件、托盘、快捷键、同步、备份与数据包、局域网远程访问；设置中的高级页保留同步协议等内容。
- 本地 SQLite 与旧库归档导入；保留历史数据、AI 改动记录及撤销。

1.6 起已移除随手记小窗及其全局快捷键、截图读文字、问答、整理/查重，我的一天（列表、便签、先做这 3 件、开始使用卡片）、主窗口四象限（含 AI 体检及手动紧急入口）、日历、统计、有截止视图、清单/保存筛选和模板界面，以及高级页中的内置 AI 设置与模型服务；首次启动会清理旧 AI 配置和密钥，其他数据和数据库结构保留。

## 截图

以下全部为合成演示数据，来源及原图指纹见[截图说明](docs/assets/screenshots/README.md)。

![问题详情与合成照片](docs/assets/screenshots/item-detail-light.png)

## 安装

当前产物只在本地交付，尚无在线下载地址。

电脑端从 1.2.0 起展示名为「闪记」；安装包及免安装 ZIP 使用 `shanji-<版本>-x64-setup.exe` 和 `shanji-<版本>-x64-portable.zip`，仍运行 `工程记录.exe`。改名只影响展示，原数据目录、exe 文件名与应用身份保持不变。

| 方式 | 文件与操作 |
| --- | --- |
| 安装包 | `release/<版本>/shanji-<版本>-x64-setup.exe`，运行向导并选择安装目录 |
| 免安装版 | `release/<版本>/shanji-<版本>-x64-portable.zip`，完整解压后运行 `工程记录.exe` |

先用同目录的 `SHA256SUMS.txt` 校验文件。安装器完成后不会自动启动，卸载保留用户数据。ZIP 版也默认使用下述数据目录；“免安装”并不表示数据跟随可执行文件。系统通知来源名称建议使用 NSIS 安装版，详见[安装与通知说明](docs/guide/安装与通知说明.md)。

## 数据存在哪里，怎么备份

正式版默认数据目录为 `%APPDATA%\工程记录\`，数据库为 `data.db`，照片在 `照片/`，AI 记忆在 `记忆/`，备份在 `备份/自动/` 和 `备份/手动/`，窗口偏好在 `ui-state.json`。启动自检记录在 `startup-check.json`。开发态使用 `%APPDATA%\工程记录-dev\`。

在设置中使用手动备份，保存生成的备份库；照片和记忆另行备份（完整数据包会一起带上）。要复制完整目录，请从托盘选择“退出”，确认程序结束后再复制，以免遗漏 SQLite WAL 中的数据。不要在应用运行时覆盖数据库。换电脑或 Windows 用户后，云盘凭据可能无法解密，需要重新输入；备份文件也应视为私密数据。详见[数据与备份](docs/guide/数据与备份.md)和[安全说明](SECURITY.md)。

当前 schema v3 的恢复：退出程序和托盘，把现有 `data.db`、`data.db-wal`、`data.db-shm` 一起移走保留，再将备份库复制为 `data.db`；照片和记忆另恢复，或从完整数据包一起解出。启动后先关闭同步，核对数据无误再打开（首次核对可临时断网，防止恢复库中的旧设置自动启动同步）。v3 不能就地降回 v2，恢复点之后的修改不会保留；跨 Windows 用户要重新填同步凭据。`db:import` 不是恢复命令。完整数据包在设置「备份与数据」分节里导出。

## 和手机同步

电脑端和手机端闪记需要配置相同的 WebDAV 服务与同步目录。建议先在手机完成同步，再在电脑设置页检查同步配置和只试跑结果；确认切换条件满足后才关闭“只试跑”写闸。新建空库未获切换标记时，写闸会被强制锁定。

下行发送成功不等于手机消费成功，桌面会等待手机明确确认。1.4.0 起，安排日（哪天做）和工程 / 日常归属已随同步协议 v2 与手机互相同步；手机是旧版时自动按旧协议（1.1）同步。延期历史目前不同步。旧库切换与归档顺序见[切换手册](docs/guide/切换手册.md)、[切换方案](docs/history/cutover/P1-切换方案.md)；应用版本号和数据库 schema 版本（当前 v3）是两套编号，不要混为一谈。

## 开发

环境：Windows x64、Node.js **24.15.0 或更高的 Node 24**、npm、Git；Electron 和其余工具版本以 `package-lock.json` 为准。首次准备环境使用 `npm ci`。项目采用 Electron + React + TypeScript；SQLite 使用 Node 内置模块，无第三方原生数据库 addon。

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 开发服务与桌面壳，仅供开发；实机验收使用打包产物 |
| `npm run typecheck` | 架构边界与 core / main / app 类型检查 |
| `npm test` | Node core 测试及 Vitest app / main 测试 |
| `npm run build` | 类型检查 → 全部测试 → main/preload 与 renderer 编译 |
| `npm run lint` | oxlint；警告上限 68，由 package.json 的 --max-warnings 强制，只许降不许升 |
| `npm run docs:check` | Markdown 相对文件链接扫描 |
| `npm run pack` | 生成 `release/win-unpacked/` 验证目录 |
| `npm run dist` | 构建并生成 NSIS 与 ZIP |
| `npm run release` | 构建、打包、生成版本目录和 SHA-256 / 发版说明 |
| `npm run db:import -- <旧库> <新库> [--archive] [--soak]` | 旧版（闪记 1.x）一次性导入，生成当前 schema v3；新版库会被拒绝，恢复请直接用备份文件 |
| `npm run db:verify -- <旧库> <新库> [--archive]` | 校验导入结果；归档导入须带 --archive，浸泡模式由新库标记识别 |
| `npm run db:migrate -- <库路径> [--dry-run]` | 已有新版 v1 库迁到 v2，先备份并正常退出 |
| `npm run soak:check -- [存档目录]` | 历史离线对拍工具，依赖脚本指定的旧库；执行前核对输入，不属于发版门禁 |

## 构建与发版

运行 `npm run release` 后，`release/<版本>/` 包含 NSIS、ZIP、`SHA256SUMS.txt` 和从[变更日志](CHANGELOG.md)提取的 `RELEASE_NOTES.md`。构建必须先通过测试，打包禁用 npmRebuild 和自动发布，安装 / 卸载图标使用定稿“日食光环”。完整流程见[构建与发版](docs/guide/构建与发版.md)。

CI 已配置 Windows 构建、lint 与文档检查；仓库有私有 GitHub 远端，不公开发布，托管 CI 是否实际运行未核实。版本号仅在 `package.json` 和锁文件根包信息维护，界面与安装包从这里取值。

## 目录结构

```text
app/                 React 界面与 renderer 测试
core/                业务、SQLite 适配、schema、同步协议与测试
main/                Electron 壳、preload、IPC、凭据与多窗口
build/               构建、发版、检查脚本和定稿图标
  legacy/            无运行引用的一次性脚本
docs/                使用手册、架构、ADR、交付历史与设计资产
.github/             CI、issue 和 PR 模板
release/             本地构建产物，Git 忽略
```

main 是唯一写者；renderer 通过受限 IPC 请求操作，core 可脱离 Electron 独立测试。

## 文档索引

- [全部文档](docs/README.md)、[用户手册](docs/guide/README.md)、[架构](docs/architecture/README.md)、[决策记录](docs/adr/README.md)。
- [交付与验收历史](docs/history/README.md)、[设计资产](docs/assets/README.md)。
- [参与开发](CONTRIBUTING.md)、[安全边界](SECURITY.md)、[变更日志](CHANGELOG.md)。

## 许可

Copyright (c) 2026 程环宇. All rights reserved. 本仓库参照成熟开源项目整理，保留所有权利，未授予开源许可，尚未公开发布。详见 [LICENSE](LICENSE)。第三方资料仍受各自权利约束。
