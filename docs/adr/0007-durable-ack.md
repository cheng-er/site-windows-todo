# ADR 0007：下行以手机 durable ACK 为消费凭证

- 状态：已接受（提炼已有决定，无新增产品决定）
- 记录日期：2026-10-01

## 背景

WebDAV 单一信封若提前覆盖，会丢失手机尚未消费的事件。

## 决定

持久化 pending delivery，等待精确 ACK 前重复发送同一字节信封；ACK 后事务内标 delivered 并清 pending。

## 后果

网络 PUT 成功不代表事件已消费；卡住状态必须可见，逃生操作须保留队列与审计语义。

## 出处

- [R0-复核简报.md](../history/p0/reliability/R0-复核简报.md)
- [R0b-实施清单.md](../history/p0/reliability/R0b-实施清单.md)
