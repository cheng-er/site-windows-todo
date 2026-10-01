# 金标 fixture

**原件在 `site-windows-r2\设计\契约\金标\`，这里是副本。**

为什么复制而不是引用原路径：测试输入应当与测试同版本管理。
指向隔壁仓的绝对路径会让「换台机器 clone 下来跑不了测试」，
而且隔壁仓一改，这边的测试会在毫无提示的情况下改变含义。

**改动纪律**：这些文件是契约的一部分，**不许为了让测试通过而改它们**。
真需要改（协议升级），先改原件，再同步过来，并在 `docs/architecture/01-架构-进程分工与传输壳.md` §七留一行。

`core/test/sync-fixtures.test.ts` 会核对副本与原件是否一致（原件可达时）。

| 文件 | 覆盖什么 |
| --- | --- |
| `上行-全能力.json` | 全能力对端：三类三状态 · presence 显式清空 · recent_closed · tombstones · `acked_delivery_id` |
| `上行-legacy对端.json` | **无 capabilities 键** = legacy 对端：只有 `item_type`/中文 `status`，无 canonical 字段、无 `status_updated_at_ms` |
| `上行-旧APK残留-兼容.json` | 旧能力位名（`canonical_five_types`）＋ 旧枚举值（`DAILY_REMINDER`/`SITE_FACT`/`IN_PROGRESS`/`WAITING`/`CANCELLED`），**只读不写** |
| `下行-全事件.json` | 七种下行事件各一条的完整 payload · `downlink_ack_v1` · `delivery_id` |
| `update-delete-v1.1.json` | 删除事件 ＋ `live_record` |
