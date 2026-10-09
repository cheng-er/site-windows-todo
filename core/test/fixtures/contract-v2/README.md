# v2 金标索引

本目录是 P4-0 的静态文档样例，未接入或运行任何代码测试。依据[契约定稿](../../../../docs/architecture/04-同步协议v2契约.md)；完整前置状态和预期见[场景断言](场景断言.json)。所有记录/标识均为人工样例，不含真实数据或个人配置。

根目录上行/下行输入文件是完整拟定 JSON 信封；新增 `本地/` 输入是动作/构造/故障注入说明，`期望/` 是离线输出，都不属于线信封。合法线样例需按前置会话/本地值解释；畸形、旧端误投、仅改 protocol 等文件是故意的反例。读者不能把本机输入、期望或场景断言上传到同步目录。期望 ACK=null 指不确认当前批次，旧已完成 ACK 可继续重发。

| 输入文件 | 输入与期望（一行） |
| --- | --- |
| [上行-01-旧手机到新电脑.json](上行-01-旧手机到新电脑.json) | 输入旧手机 1.1 快照且缺新字段；新电脑保留已有 daily/安排日，新建项才默认 work/空。 |
| [上行-02-新手机兼容到旧电脑.json](上行-02-新手机兼容到旧电脑.json) | 输入新手机的兼容快照（只公布能力、不带新业务字段）；旧电脑按 1.1 插入。 |
| [下行-01-旧电脑到新手机.json](下行-01-旧电脑到新手机.json) | 输入旧电脑 1.1 create；新手机默认 work/空，不进入 v2；有 ACK 能力时按旧规则 ACK。 |
| [下行-02-新电脑兼容到旧手机.json](下行-02-新电脑兼容到旧手机.json) | 输入新电脑兼容 create 与 OFFER；0.27.2 忽略 OFFER、应用已知事件，ACK 旧批但不接受 v2。 |
| [下行-03-协商OFFER.json](下行-03-协商OFFER.json) | 输入无业务的 1.1 OFFER；新手机持久保存提议并准备 ACCEPT，旧手机忽略；都不生成 delivery ACK。 |
| [上行-03-协商ACCEPT.json](上行-03-协商ACCEPT.json) | 输入匹配 OFFER 的 1.1 ACCEPT；新电脑无旧 pending 才持久激活并发 2.0 空帧，旧电脑只读取旧格式。 |
| [下行-04-协商ACTIVE.json](下行-04-协商ACTIVE.json) | 输入匹配已持久 ACCEPT 的 2.0 空帧；新手机激活后下一份上行才带新字段；旧 APK 整文件拒收。 |
| [上行-04-v2新字段.json](上行-04-v2新字段.json) | 输入已激活新手机的归属和未来安排日；新电脑按独立版本写入，旧电脑整份拒收 schema 2.0。 |
| [下行-05-v2新事件.json](下行-05-v2新事件.json) | 输入已激活电脑的 domain/my_day；新手机写入并完整 ACK，旧 APK 整份拒收，不执行任何兄弟事件。 |
| [上行-05-v2缺字段.json](上行-05-v2缺字段.json) | 输入 v2 条目缺归属和安排日；已有值不动，新条目默认 work/空，默认不铸新字段主张。 |
| [下行-06-v2缺字段.json](下行-06-v2缺字段.json) | 输入 v2 create 缺新字段；新 ID 默认 work/空，已有手机 myDayDate 不动；批次完整 ACK。 |
| [上行-06-v2清空.json](上行-06-v2清空.json) | 输入正版本 null；新电脑把归属重置 work、安排日清空，并保存 sj 版本而非删除版本。 |
| [下行-07-v2清空.json](下行-07-v2清空.json) | 输入电脑两个正版本 null；手机重置 work/不安排，保留版本并 ACK；缺键不能代替 null。 |
| [上行-07-v2同毫秒冲突.json](上行-07-v2同毫秒冲突.json) | 输入手机与电脑同毫秒不同值；电脑作者胜，保存冲突诊断并以原 pc 版本回送，不能重铸时间。 |
| [下行-08-v2同毫秒冲突.json](下行-08-v2同毫秒冲突.json) | 输入电脑同毫秒竞争值；手机采用 pc 胜者，完整 ACK，保留原 sj 值并显示采用原因。 |
| [上行-08-迁移保留手机安排日.json](上行-08-迁移保留手机安排日.json) | 输入手机非空零戳基线；电脑不同非空零戳安排日让给手机并留档，电脑已有 daily 不因缺键变 work。 |
| [下行-09-迁移电脑基线.json](下行-09-迁移电脑基线.json) | 输入电脑 daily/非空安排零戳；手机接归属，但已有手机安排零戳胜出，ACK 并回传手机日期。 |
| [上行-09-畸形日期和合法兄弟.json](上行-09-畸形日期和合法兄弟.json) | 输入非法真实日期与合法兄弟；电脑不动坏项安排日、写好项归属，PARTIAL 并回传逐项处理诊断。 |
| [下行-10-畸形日期和合法兄弟.json](下行-10-畸形日期和合法兄弟.json) | 输入非法日期与合法兄弟；手机提交好项及其账本、PARTIAL，不 ACK；重投好项不再写。 |
| [下行-11-未知事件.json](下行-11-未知事件.json) | 输入未定义 delay 与合法 domain；手机应用合法兄弟、PARTIAL，未知事件阻止整批 ACK，不能伪装 REJECTED。 |
| [下行-12-永久拒绝REJECTED.json](下行-12-永久拒绝REJECTED.json) | 输入问题改 daily；手机保留 work，持久 REJECTED 原因，PARTIAL 但完整 ACK，后续投递继续。 |
| [上行-10-问题归日常被拒绝.json](上行-10-问题归日常被拒绝.json) | 输入问题归日常快照；电脑拒绝该归属并保留 work，PARTIAL，回执使手机也能看见未采用原因。 |
| [上行-11-REJECTED完整ACK.json](上行-11-REJECTED完整ACK.json) | 输入匹配 pending 的完整拒绝回执；电脑结束投递，另存拒绝审计，显示未采用，不记业务成功。 |
| [上行-12-ACK缺结果.json](上行-12-ACK缺结果.json) | 输入 ACK ID 匹配但缺逐条结果；电脑 PARTIAL，原 pending/outbox 保留，不按裸 ACK 结清。 |
| [下行-13-重复投递.json](下行-13-重复投递.json) | 输入已终局处理的同 delivery 原文再投；手机不重复写/弹，只重发原完整回执。 |
| [上行-13-重复拒绝ACK.json](上行-13-重复拒绝ACK.json) | 输入已经结清的拒绝 ACK 再投；电脑不结算新 pending、不重复拒绝清单，旧拒绝仍可见。 |
| [上行-14-重复快照.json](上行-14-重复快照.json) | 输入相同 snapshot_id/业务内容重投；电脑不重复写字段或审计，重发该快照原处理回执。 |
| [下行-14-已闭环陈旧幂等.json](下行-14-已闭环陈旧幂等.json) | 输入已闭环项的同截止值旧版本；手机先判陈旧幂等，STALE 且 ACK，不误报永久拒绝。 |
| [下行-15-已闭环真实改期拒绝.json](下行-15-已闭环真实改期拒绝.json) | 输入要改变已闭环截止的新版本；手机 REJECTED/TARGET_CLOSED，PARTIAL，持久回执后 ACK。 |
| [下行-16-值在场缺版本.json](下行-16-值在场缺版本.json) | 输入安排日有值但缺独立版本；手机判畸形，不借 generated_at，PARTIAL 不 ACK。 |
| [下行-17-完整版本碰撞.json](下行-17-完整版本碰撞.json) | 输入同毫秒且同作者、不同日期；手机保留本地并持久冲突，REJECTED/VERSION_COLLISION 后 ACK。 |
| [下行-18-能力撤回兼容帧.json](下行-18-能力撤回兼容帧.json) | 输入成功解析的 1.1 兼容空帧且无 OFFER/v2 能力；新手机撤销会话，保留新字段，下一份上传退回 1.0。 |
| [上行-15-旧包回退兼容帧.json](上行-15-旧包回退兼容帧.json) | 输入旧包新的 1.1 快照、无 v2 ACCEPT；新电脑暂停 v2 pending、撤销会话，保留本地新值并改兼容格式。 |
| [下行-19-错误会话.json](下行-19-错误会话.json) | 输入 schema 2.0 但会话不匹配；新手机整文件失败，无兄弟应用、不 ACK。 |
| [下行-20-仅改protocol反例.json](下行-20-仅改protocol反例.json) | 输入 schema 1.0 仅把 protocol 改 2.0；旧 APK 仍应用 create 并 ACK，证明此格式不能用于发送 v2。 |
| [下行-21-共享提醒.json](下行-21-共享提醒.json) | 输入共享提醒的新 instant；手机保存值和待调度任务后 ACK，截止/安排不变，系统调度失败另行可见重试。 |
| [上行-16-共享提醒.json](上行-16-共享提醒.json) | 输入手机共享提醒；电脑合并提醒独立戳，只有本机提醒开启才安排，due/my_day 缺键不变。 |
| [上行-17-有版本无值.json](上行-17-有版本无值.json) | 输入只有安排版本但缺值键；电脑畸形诊断，绝不当作清空已有安排日。 |
| [下行-22-缺特性越界事件.json](下行-22-缺特性越界事件.json) | 输入仅选 domain 的会话却带 my_day；手机判未协商特性，PARTIAL 不 ACK，已有安排日不动。 |
| [下行-23-上行业务拒绝回执.json](下行-23-上行业务拒绝回执.json) | 输入电脑对手机快照的拒绝回执空帧；手机关联原 snapshot 显示未采用，不改业务、不产生下行 ACK。 |

提醒“稍后”的额外本地断言：收到共享提醒后点稍后，本机 snoozed_until=点击时刻+1小时；due_at、remind_at、my_day_date 与各自版本逐字不变，不置共享快照脏标。对端继续按自己的本机开关提醒。此动作没有新线信封，因此不伪造 snooze JSON 事件。

重复验证组：下行-05 与下行-13 内容完全相同；上行-04 与上行-14 内容完全相同；上行-11 与上行-13 内容完全相同。原结果和业务账本都必须保留。

## 返工新增成对金标

线信封仍位于本目录；本机动作、发送端构造和故障注入输入在 `本地/`，都有 `kind=local_action`，不属于同步协议线字段。每个新增输入都有 `期望/` 中一份输出和一条场景断言；期望输出与断言 `expected` 完全一致。期望中 records 仅列关键字段，未列字段保持原值；诊断、动作和审计字段仅为本地断言，不上传。

| 场景 ID | 输入 | 期望输出 | 场景断言 |
| --- | --- | --- | --- |
| M2-ACTIVE-ID不匹配 | [下行-24-ACTIVE-ID不匹配.json](下行-24-ACTIVE-ID不匹配.json) | [期望/M2-ACTIVE-ID不匹配.json](期望/M2-ACTIVE-ID不匹配.json) | 仅 sync_session_id 等于持久 ACCEPT.offer_id 且 features 相等才激活；失败保持持久状态且不 ACK。 |
| M2-ACTIVE-特性不匹配 | [下行-24-ACTIVE-特性不匹配.json](下行-24-ACTIVE-特性不匹配.json) | [期望/M2-ACTIVE-特性不匹配.json](期望/M2-ACTIVE-特性不匹配.json) | 仅 sync_session_id 等于持久 ACCEPT.offer_id 且 features 相等才激活；失败保持持久状态且不 ACK。 |
| M2-ACTIVE-无持久ACCEPT | [下行-24-ACTIVE-无持久ACCEPT.json](下行-24-ACTIVE-无持久ACCEPT.json) | [期望/M2-ACTIVE-无持久ACCEPT.json](期望/M2-ACTIVE-无持久ACCEPT.json) | 仅 sync_session_id 等于持久 ACCEPT.offer_id 且 features 相等才激活；失败保持持久状态且不 ACK。 |
| S1-02-迟到ACCEPT | [上行-18-迟到ACCEPT.json](上行-18-迟到ACCEPT.json) | [期望/S1-02-迟到ACCEPT.json](期望/S1-02-迟到ACCEPT.json) | 已撤销 OFFER 的迟到 ACCEPT 不能复活旧会话，只接受新的未撤销 OFFER。 |
| S1-04-pending未结清 | [上行-19-pending未结清ACCEPT.json](上行-19-pending未结清ACCEPT.json) | [期望/S1-04-pending未结清.json](期望/S1-04-pending未结清.json) | 先结清旧 pending；收到合法 ACCEPT 仍不能以 ACTIVE 覆盖原批。 |
| S1-04-OFFER不得覆盖或附加pending | [本地/S1-04-OFFER不得覆盖或附加pending.json](本地/S1-04-OFFER不得覆盖或附加pending.json) | [期望/S1-04-OFFER不得覆盖或附加pending.json](期望/S1-04-OFFER不得覆盖或附加pending.json) | OFFER 延后发送，重投的旧 pending 原文不变，不附加 OFFER。 |
| S1-05-上行protocol缺失 | [上行-20-protocol缺失.json](上行-20-protocol缺失.json) | [期望/S1-05-上行protocol缺失.json](期望/S1-05-上行protocol缺失.json) | v2 protocol 缺失或未知时，在业务及 ACK 处理前整文件拒收。 |
| S1-05-上行protocol未知 | [上行-20-protocol未知.json](上行-20-protocol未知.json) | [期望/S1-05-上行protocol未知.json](期望/S1-05-上行protocol未知.json) | v2 protocol 缺失或未知时，在业务及 ACK 处理前整文件拒收。 |
| S1-05-下行protocol缺失 | [下行-25-protocol缺失.json](下行-25-protocol缺失.json) | [期望/S1-05-下行protocol缺失.json](期望/S1-05-下行protocol缺失.json) | v2 protocol 缺失或未知时，在业务及 ACK 处理前整文件拒收。 |
| S1-05-下行protocol未知 | [下行-25-protocol未知.json](下行-25-protocol未知.json) | [期望/S1-05-下行protocol未知.json](期望/S1-05-下行protocol未知.json) | v2 protocol 缺失或未知时，在业务及 ACK 处理前整文件拒收。 |
| S1-06-快照ID换内容 | [上行-21-快照ID换内容.json](上行-21-快照ID换内容.json) | [期望/S1-06-快照ID换内容.json](期望/S1-06-快照ID换内容.json) | 同 snapshot_id 改任一业务内容必须整文件失败，连附带 ACK 都不结算。 |
| S1-07-事件ID换内容 | [下行-26-事件ID换内容.json](下行-26-事件ID换内容.json) | [期望/S1-07-事件ID换内容.json](期望/S1-07-事件ID换内容.json) | 第二个事件复用 event_id 改 payload，必须预检并阻止第一个合法事件写入。 |
| S1-07-投递ID换内容 | [下行-27-投递ID换内容.json](下行-27-投递ID换内容.json) | [期望/S1-07-投递ID换内容.json](期望/S1-07-投递ID换内容.json) | 同 delivery_id 换内容拒收，不覆盖原 marker/回执，也不应用合法兄弟。 |
| S1-08-首次v2快照隔离旧ACK | [本地/S1-08-首次v2快照隔离旧ACK.json](本地/S1-08-首次v2快照隔离旧ACK.json) | [期望/S1-08-首次v2快照隔离旧ACK.json](期望/S1-08-首次v2快照隔离旧ACK.json) | 第一次 v2 上行直接省略旧 ACK，旧 marker 仍留在 1.1 命名空间。 |
| S1-09-同快照补新ACK | [上行-22-同快照补新ACK.json](上行-22-同快照补新ACK.json) | [期望/S1-09-同快照补新ACK.json](期望/S1-09-同快照补新ACK.json) | 快照业务去重后仍独立处理新增完整 ACK，结清 pending 并保留拒绝证据。 |
| S1-10-上行非法版本 | [上行-23-非法版本.json](上行-23-非法版本.json) | [期望/S1-10-上行非法版本.json](期望/S1-10-上行非法版本.json) | 浮点、负值、字符串、超安全整数四类版本均畸形，不借全局戳补齐。 |
| S1-10-下行非法版本 | [下行-28-非法版本.json](下行-28-非法版本.json) | [期望/S1-10-下行非法版本.json](期望/S1-10-下行非法版本.json) | 浮点、负值、字符串、超安全整数四类版本均畸形，不借全局戳补齐。 |
| S1-11-上行零版本清空 | [上行-24-零版本清空.json](上行-24-零版本清空.json) | [期望/S1-11-上行零版本清空.json](期望/S1-11-上行零版本清空.json) | 零戳的 domain=null/work 和安排日=null 都不能覆盖已有主张。 |
| S1-11-下行零版本清空 | [下行-29-零版本清空.json](下行-29-零版本清空.json) | [期望/S1-11-下行零版本清空.json](期望/S1-11-下行零版本清空.json) | 零戳的 domain=null/work 和安排日=null 都不能覆盖已有主张。 |
| S1-13-接收端不联动提醒 | [下行-30-接收端不联动提醒.json](下行-30-接收端不联动提醒.json) | [期望/S1-13-接收端不联动提醒.json](期望/S1-13-接收端不联动提醒.json) | 即使提醒未跟安排日移动，接收端只合并原断言，不再联动、重铸或纠正提醒。 |
| S1-14-非法旧安排日迁移 | [本地/S1-14-非法旧安排日迁移.json](本地/S1-14-非法旧安排日迁移.json) | [期望/S1-14-非法旧安排日迁移.json](期望/S1-14-非法旧安排日迁移.json) | 非法旧字面值留迁移诊断，暂停字段外发，不静默丢失或变成今日。 |
| S1-15-recent_closed独立合并 | [上行-25-recent_closed独立合并.json](上行-25-recent_closed独立合并.json) | [期望/S1-15-recent_closed独立合并.json](期望/S1-15-recent_closed独立合并.json) | 同 ID 跨 items/recent_closed 按字段独立仲裁，闭环 status 不被 items 的 OPEN 拉回。 |
| S1-16-create合并已有ID | [下行-31-create合并已有ID.json](下行-31-create合并已有ID.json) | [期望/S1-16-create合并已有ID.json](期望/S1-16-create合并已有ID.json) | 已有 ID 的 create 仍合并有主张新字段，按独立版本保留较新的手机正文。 |
| S1-17-create类型冲突 | [下行-32-create类型冲突.json](下行-32-create类型冲突.json) | [期望/S1-17-create类型冲突.json](期望/S1-17-create类型冲突.json) | 已有目标 type 冲突拒绝整个 create，新字段也不写；持久拒绝后 ACK。 |
| S1-18-目标墓碑归档缺失 | [下行-33-目标墓碑归档缺失.json](下行-33-目标墓碑归档缺失.json) | [期望/S1-18-目标墓碑归档缺失.json](期望/S1-18-目标墓碑归档缺失.json) | 分别持久 TARGET_DELETED/ARCHIVED/MISSING，不复活墓碑、不写归档来源、不隐式 create。 |
| S1-19-同批排序与独立槽 | [本地/S1-19-同批排序与独立槽.json](本地/S1-19-同批排序与独立槽.json) | [期望/S1-19-同批排序与独立槽.json](期望/S1-19-同批排序与独立槽.json) | 遵守组间顺序，组内不额外规定顺序；domain 连改合并但不得吞掉 my_day。 |
| S1-20-记录不可设截止提醒 | [下行-34-记录不可设截止提醒.json](下行-34-记录不可设截止提醒.json) | [期望/S1-20-记录不可设截止提醒.json](期望/S1-20-记录不可设截止提醒.json) | WORK_NOTE 的非空 due/remind 永久拒绝，完整回执后 ACK 且不写任何时间。 |
| S1-21-数据库可重试失败不ACK | [本地/S1-21-数据库可重试失败不ACK.json](本地/S1-21-数据库可重试失败不ACK.json) | [期望/S1-21-数据库可重试失败不ACK.json](期望/S1-21-数据库可重试失败不ACK.json) | 首条事务提交、次条异常时保留首条账本但不 ACK；重试只完成未终局条目。 |
| S1-22-v2ACK不能结算旧pending | [上行-26-v2ACK不能结算旧pending.json](上行-26-v2ACK不能结算旧pending.json) | [期望/S1-22-v2ACK不能结算旧pending.json](期望/S1-22-v2ACK不能结算旧pending.json) | 即使 ID 字面匹配，v2 ACK 不得结算 1.1 pending；命名空间与格式均校验。 |
| S1-22-旧ACK不能结算v2pending | [上行-27-旧ACK不能结算v2pending.json](上行-27-旧ACK不能结算v2pending.json) | [期望/S1-22-旧ACK不能结算v2pending.json](期望/S1-22-旧ACK不能结算v2pending.json) | 兼容帧只撤销并暂停 v2 批，不以同 ID 的裸旧 ACK 标送达。 |
| S1-23-稍后仅本机 | [本地/S1-23-稍后仅本机.json](本地/S1-23-稍后仅本机.json) | [期望/S1-23-稍后仅本机.json](期望/S1-23-稍后仅本机.json) | 稍后只写原 occurrence 的本机子任务；所有共享字段和版本逐字不变、不上行。 |
| S1-23-旧按钮失效-换时刻 | [本地/S1-23-旧按钮失效-换时刻.json](本地/S1-23-旧按钮失效-换时刻.json) | [期望/S1-23-旧按钮失效-换时刻.json](期望/S1-23-旧按钮失效-换时刻.json) | 旧通知的稍后/完成均核对 occurrence 与版本，已失效时不得改数据或排任务。 |
| S1-23-旧按钮失效-清空 | [本地/S1-23-旧按钮失效-清空.json](本地/S1-23-旧按钮失效-清空.json) | [期望/S1-23-旧按钮失效-清空.json](期望/S1-23-旧按钮失效-清空.json) | 旧通知的稍后/完成均核对 occurrence 与版本，已失效时不得改数据或排任务。 |
| S1-23-旧按钮失效-DONE | [本地/S1-23-旧按钮失效-DONE.json](本地/S1-23-旧按钮失效-DONE.json) | [期望/S1-23-旧按钮失效-DONE.json](期望/S1-23-旧按钮失效-DONE.json) | 旧通知的稍后/完成均核对 occurrence 与版本，已失效时不得改数据或排任务。 |
| S1-23-旧按钮失效-删除 | [本地/S1-23-旧按钮失效-删除.json](本地/S1-23-旧按钮失效-删除.json) | [期望/S1-23-旧按钮失效-删除.json](期望/S1-23-旧按钮失效-删除.json) | 旧通知的稍后/完成均核对 occurrence 与版本，已失效时不得改数据或排任务。 |
| S1-23-旧按钮失效-同刻新版本 | [本地/S1-23-旧按钮失效-同刻新版本.json](本地/S1-23-旧按钮失效-同刻新版本.json) | [期望/S1-23-旧按钮失效-同刻新版本.json](期望/S1-23-旧按钮失效-同刻新版本.json) | 旧通知的稍后/完成均核对 occurrence 与版本，已失效时不得改数据或排任务。 |
| S1-24-暂停批1.1投影 | [本地/S1-24-暂停批1.1投影.json](本地/S1-24-暂停批1.1投影.json) | [期望/S1-24-暂停批1.1投影.json](期望/S1-24-暂停批1.1投影.json) | 新 delivery 投影原七事件并保留映射；旧批与新字段不因旧 ACK 结清。 |
| S1-24-恢复原event_id | [本地/S1-24-恢复原event_id.json](本地/S1-24-恢复原event_id.json) | [期望/S1-24-恢复原event_id.json](期望/S1-24-恢复原event_id.json) | 恢复新会话与新 delivery，原 event_id/payload 保留；已完成事件靠账本幂等。 |

| S1-13-发起端计算一次 | [本地/S1-13-发起端计算一次.json](本地/S1-13-发起端计算一次.json) | [期望/S1-13-发起端计算一次.json](期望/S1-13-发起端计算一次.json) | 仅发起设备把原安排日上的提醒按相同业务钟点挪一次，两项独立版本同事务写入；截止日不变。 |

| S1-12-时钟倒退独立铸戳 | [本地/S1-12-时钟倒退独立铸戳.json](本地/S1-12-时钟倒退独立铸戳.json) | [期望/S1-12-时钟倒退独立铸戳.json](期望/S1-12-时钟倒退独立铸戳.json) | 时钟倒退时仅取本字段已知版本+1，既不回退到 now，也不借更高的 domain 版本。 |

## 终验覆盖处置表

S1-01～25 按终验报告①～㉕逐项编号，S1-26 是“另”项。所有补金标项均须移植到 P4-2 对应端离线 fixture/领域/状态机测试；这张表只认领后续验证，不声称当前代码通过。

| 报告编号 | 必须条款与处置 | 成对金标/场景，或移交端与测试 |
| --- | --- | --- |
| S1-01 | 能力严格布尔：显式移交 P4-2 测试 | 两端编解码参数化测试：电脑 sync-protocol.test.ts；手机 ItemPoolSyncCodecTest.kt；具体断言见契约 8.3 |
| S1-02 | 撤销后迟到 ACCEPT：补金标 | [S1-02-迟到ACCEPT](上行-18-迟到ACCEPT.json) ↔ [期望](期望/S1-02-迟到ACCEPT.json) |
| S1-03 | 强制 1.1 持久开关：显式移交 P4-2 测试 | 两端设置持久化/引擎状态机测试：电脑 sync-engine.test.ts；手机 SettingsRepository 与 ItemPoolSyncRuntimeTest.kt；具体断言见契约 8.3 |
| S1-04 | pending 未结清不激活、控制帧不覆盖：补金标 | [S1-04-pending未结清](上行-19-pending未结清ACCEPT.json) ↔ [期望](期望/S1-04-pending未结清.json)；[S1-04-OFFER不得覆盖或附加pending](本地/S1-04-OFFER不得覆盖或附加pending.json) ↔ [期望](期望/S1-04-OFFER不得覆盖或附加pending.json) |
| S1-05 | v2 protocol 缺失/未知整拒：补金标 | [S1-05-上行protocol缺失](上行-20-protocol缺失.json) ↔ [期望](期望/S1-05-上行protocol缺失.json)；[S1-05-上行protocol未知](上行-20-protocol未知.json) ↔ [期望](期望/S1-05-上行protocol未知.json)；[S1-05-下行protocol缺失](下行-25-protocol缺失.json) ↔ [期望](期望/S1-05-下行protocol缺失.json)；[S1-05-下行protocol未知](下行-25-protocol未知.json) ↔ [期望](期望/S1-05-下行protocol未知.json) |
| S1-06 | 同 snapshot_id 换业务内容：补金标 | [S1-06-快照ID换内容](上行-21-快照ID换内容.json) ↔ [期望](期望/S1-06-快照ID换内容.json) |
| S1-07 | 同 event_id/delivery_id 换内容整拒：补金标 | [S1-07-事件ID换内容](下行-26-事件ID换内容.json) ↔ [期望](期望/S1-07-事件ID换内容.json)；[S1-07-投递ID换内容](下行-27-投递ID换内容.json) ↔ [期望](期望/S1-07-投递ID换内容.json) |
| S1-08 | 首次激活隔离旧 ACK：补金标 | [S1-08-首次v2快照隔离旧ACK](本地/S1-08-首次v2快照隔离旧ACK.json) ↔ [期望](期望/S1-08-首次v2快照隔离旧ACK.json) |
| S1-09 | 同快照补新 ACK 仍结算：补金标 | [S1-09-同快照补新ACK](上行-22-同快照补新ACK.json) ↔ [期望](期望/S1-09-同快照补新ACK.json) |
| S1-10 | 四类非法版本：补金标 | [S1-10-上行非法版本](上行-23-非法版本.json) ↔ [期望](期望/S1-10-上行非法版本.json)；[S1-10-下行非法版本](下行-28-非法版本.json) ↔ [期望](期望/S1-10-下行非法版本.json) |
| S1-11 | 零版本 null/domain 重置拒收：补金标 | [S1-11-上行零版本清空](上行-24-零版本清空.json) ↔ [期望](期望/S1-11-上行零版本清空.json)；[S1-11-下行零版本清空](下行-29-零版本清空.json) ↔ [期望](期望/S1-11-下行零版本清空.json) |
| S1-12 | 时钟倒退新戳：补本机金标并移交 P4-2 测试 | [S1-12-时钟倒退独立铸戳](本地/S1-12-时钟倒退独立铸戳.json) ↔ [期望](期望/S1-12-时钟倒退独立铸戳.json)； 两端领域单元测试与仓储事务测试：电脑 domain/item；手机 RecordChangeCoordinator/RoomOfflineRecordStore；具体断言见契约 8.3 |
| S1-13 | 提醒只在发起端计算：补金标 | [S1-13-发起端计算一次](本地/S1-13-发起端计算一次.json) ↔ [期望](期望/S1-13-发起端计算一次.json)；[S1-13-接收端不联动提醒](下行-30-接收端不联动提醒.json) ↔ [期望](期望/S1-13-接收端不联动提醒.json) |
| S1-14 | 非法旧安排日迁移诊断：补金标 | [S1-14-非法旧安排日迁移](本地/S1-14-非法旧安排日迁移.json) ↔ [期望](期望/S1-14-非法旧安排日迁移.json) |
| S1-15 | recent_closed 独立合并：补金标 | [S1-15-recent_closed独立合并](上行-25-recent_closed独立合并.json) ↔ [期望](期望/S1-15-recent_closed独立合并.json) |
| S1-16 | create 合并已有 ID：补金标 | [S1-16-create合并已有ID](下行-31-create合并已有ID.json) ↔ [期望](期望/S1-16-create合并已有ID.json) |
| S1-17 | create/promote type 冲突：补金标 | [S1-17-create类型冲突](下行-32-create类型冲突.json) ↔ [期望](期望/S1-17-create类型冲突.json) |
| S1-18 | 目标删除/归档/缺失：补金标 | [S1-18-目标墓碑归档缺失](下行-33-目标墓碑归档缺失.json) ↔ [期望](期望/S1-18-目标墓碑归档缺失.json) |
| S1-19 | 同批排序及独立字段槽：补金标 | [S1-19-同批排序与独立槽](本地/S1-19-同批排序与独立槽.json) ↔ [期望](期望/S1-19-同批排序与独立槽.json) |
| S1-20 | TYPE_NOT_SCHEDULABLE：补金标 | [S1-20-记录不可设截止提醒](下行-34-记录不可设截止提醒.json) ↔ [期望](期望/S1-20-记录不可设截止提醒.json) |
| S1-21 | RETRYABLE_ERROR 不 ACK：补金标 | [S1-21-数据库可重试失败不ACK](本地/S1-21-数据库可重试失败不ACK.json) ↔ [期望](期望/S1-21-数据库可重试失败不ACK.json)；两端运行时故障注入 |
| S1-22 | 两代 pending 不混用：补金标 | [S1-22-v2ACK不能结算旧pending](上行-26-v2ACK不能结算旧pending.json) ↔ [期望](期望/S1-22-v2ACK不能结算旧pending.json)；[S1-22-旧ACK不能结算v2pending](上行-27-旧ACK不能结算v2pending.json) ↔ [期望](期望/S1-22-旧ACK不能结算v2pending.json) |
| S1-23 | 本机稍后及旧按钮失效：补金标 | [S1-23-稍后仅本机](本地/S1-23-稍后仅本机.json) ↔ [期望](期望/S1-23-稍后仅本机.json)；[S1-23-旧按钮失效-换时刻](本地/S1-23-旧按钮失效-换时刻.json) ↔ [期望](期望/S1-23-旧按钮失效-换时刻.json)；[S1-23-旧按钮失效-清空](本地/S1-23-旧按钮失效-清空.json) ↔ [期望](期望/S1-23-旧按钮失效-清空.json)；[S1-23-旧按钮失效-DONE](本地/S1-23-旧按钮失效-DONE.json) ↔ [期望](期望/S1-23-旧按钮失效-DONE.json)；[S1-23-旧按钮失效-删除](本地/S1-23-旧按钮失效-删除.json) ↔ [期望](期望/S1-23-旧按钮失效-删除.json)；[S1-23-旧按钮失效-同刻新版本](本地/S1-23-旧按钮失效-同刻新版本.json) ↔ [期望](期望/S1-23-旧按钮失效-同刻新版本.json)；P4-2 两端仓储/动作策略，P4-3 两端通知集成 |
| S1-24 | 暂停投影和原 event_id 恢复：补金标 | [S1-24-暂停批1.1投影](本地/S1-24-暂停批1.1投影.json) ↔ [期望](期望/S1-24-暂停批1.1投影.json)；[S1-24-恢复原event_id](本地/S1-24-恢复原event_id.json) ↔ [期望](期望/S1-24-恢复原event_id.json)；两端暂停/恢复持久化状态机 |
| S1-25 | 换回旧电脑前强制 1.1：显式移交 P4-2 测试 | 手机 ItemPoolSyncRuntimeTest.kt 的回退状态机/编码测试，电脑 sync-engine.test.ts 的双栈互读测试；具体断言见契约 8.3 |
| S1-26 | 网络失败/畸形不自动降级：显式移交 P4-2 测试 | 两端运行时故障注入测试：电脑 sync-engine.test.ts；手机 ItemPoolSyncRuntimeTest.kt；具体断言见契约 8.3 |
| M1/M2/闭合-1/拆单-状态 | 改正 remindAt 事实；绑定会话键、状态与 OFFER/pending 规则 | 原协商场景上行-03-1、下行-04-1 已补相等断言；新增 M2-ACTIVE 三例、S1-04 两例、S1-23 六例；均有成对期望。 |
