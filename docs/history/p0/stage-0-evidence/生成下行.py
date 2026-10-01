#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""阶段 0 · 撤销闭环真机实测 —— 生成四份下行 JSON

用法：
    python 生成下行.py

在同目录产出 1-create.json / 2-close.json / 3-undo.json / 4-delete.json。
时间戳在运行时现取，所以不会有"陈旧戳被对端忽略"的问题。

格式依据：site-windows-r2\\设计\\契约\\金标\\下行-全事件.json
常量依据：site-windows-r2\\设计\\契约\\item-pool-contract.json

红线：本脚本只写本地文件，不碰云盘、不碰任何数据库。
"""

import io
import json
import os
import time
from datetime import datetime, timedelta, timezone

# 写死 +08:00，不跟运行环境的时区走。
# 两端都在中国，金标用的也是 +08:00；脚本在哪台机器上跑都必须产出同一份东西，
# 否则"我这里生成的"和"你那里生成的"不是一回事，实测结论就不可复现。
CST = timezone(timedelta(hours=8))

HERE = os.path.dirname(os.path.abspath(__file__))

# 一次性测试项。前缀 pc- 是契约规定的电脑端 id 规则；
# 带 t0 与日期，肉眼一看就知道是实测产物，绝不会跟真实事项混淆。
ITEM_ID = "pc-t0-undo-" + datetime.now(CST).strftime("%Y%m%d")

NOW_MS = int(time.time() * 1000)


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, CST).strftime("%Y-%m-%dT%H:%M:%S+08:00")


def day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, CST).strftime("%Y-%m-%d")


def envelope(events, ms):
    """下行信封。四个键的顺序与取值照金标，能力位四项全开。"""
    return {
        "schema_version": "1.0",
        "protocol_version": "1.1",
        "capabilities": {
            "canonical_three_types": True,
            "canonical_three_statuses": True,
            "field_presence": True,
            "tombstones": True,
        },
        "generated_at": iso(ms),
        "events": events,
    }


# ── 步骤 1 · 造一条测试待办（未处理） ──────────────────────────────
T1 = NOW_MS
create = envelope([{
    "event": "create",
    "item_id": ITEM_ID,
    "payload": {
        "text": "【阶段0实测】撤销闭环验证，验完即删",
        "item_type": "task",
        "canonical_type": "WORK_TASK",
        "status": "未处理",
        "canonical_status": "OPEN",
        "category": "",
        "photos": [],
        "business_date": day(T1),
        "created_at": iso(T1),
        "created_at_ms": T1,
        "updated_at": iso(T1),
        "updated_at_ms": T1,
        "status_updated_at_ms": T1,
        "created_by": "pc",
    },
}], T1)

# ── 步骤 2 · 闭环它（对照组：先证明通道本身是通的） ────────────────
# 终态必须走 close，不能用普通 status —— 契约 03 明令。
T2 = NOW_MS + 60_000
close = envelope([{
    "event": "close",
    "item_id": ITEM_ID,
    "payload": {
        "closed_at": iso(T2),
        "closed_at_ms": T2,
        "result": "阶段0实测闭环",
        "canonical_status": "DONE",
        "status_updated_at_ms": T2,
    },
}], T2)

# ── 步骤 3 · 撤销闭环（实验组：本次实测的唯一目的） ─────────────────
# OPEN 是非终态，走 status 事件合法；戳必须严格大于步骤 2，
# 否则字段级 LWW 会判定为旧消息直接丢弃 —— 那样测出来的"不生效"是假阴性。
T3 = NOW_MS + 120_000
undo = envelope([{
    "event": "status",
    "item_id": ITEM_ID,
    "payload": {
        "status": "未处理",
        "canonical_status": "OPEN",
        "status_updated_at_ms": T3,
    },
}], T3)

# ── 步骤 4 · 清理（墓碑删除，别在手机上留垃圾） ─────────────────────
T4 = NOW_MS + 180_000
delete = envelope([{
    "event": "delete",
    "item_id": ITEM_ID,
    "payload": {
        "deleted_at": iso(T4),
        "deleted_at_ms": T4,
        "origin": "pc",
        "last_known_type": "WORK_TASK",
    },
}], T4)


def write(name, obj):
    path = os.path.join(HERE, name)
    with io.open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("  %-16s %s" % (name, path))


if __name__ == "__main__":
    print("测试项 id：%s" % ITEM_ID)
    print("戳：create=%d  close=%d  undo=%d  delete=%d" % (T1, T2, T3, T4))
    print("已生成：")
    write("1-create.json", create)
    write("2-close.json", close)
    write("3-undo.json", undo)
    write("4-delete.json", delete)
    print()
    print("下一步看同目录 README.md —— 放文件之前必须先退出旧版电脑端。")
