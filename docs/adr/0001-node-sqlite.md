# ADR 0001：使用 node:sqlite 及单一数据库适配层

- 状态：已接受（提炼已有决定，无新增产品决定）
- 记录日期：2026-10-01

## 背景

Electron 与系统 Node 需要共用 SQLite 逻辑，并降低原生 addon 重建成本。

## 决定

产品运行时源码仅在 `core/src/db.ts` 引入 SQLite 驱动，使用 Node 内置 `node:sqlite`；schema 仍由 `core/schema` 维护。“只在”约束的是产品运行时源码，离线导入、校验及迁移工具是例外：`core/import/import.mjs`、`core/import/verify.mjs`、`core/migrate/v1-to-v2.ts` 也直接引入 `node:sqlite`。现有边界检查约束 `core/src` 与 `main/src`，不将这些离线工具纳入运行时适配层限制。

## 后果

无第三方数据库 addon；Node / Electron 升级需要验证驱动兼容性，替换驱动集中在适配层。

## 出处

- [01-架构-进程分工与传输壳.md](../architecture/01-架构-进程分工与传输壳.md)
