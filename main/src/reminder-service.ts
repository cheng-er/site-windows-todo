/* 提醒卡片调度服务 —— 「算什么、记什么账」在 core/reminders.ts，「怎么弹」在这里
 *
 * 这一层是接线：卡片窗口的生命周期、弹出队列、再响推进、
 * 托盘小点、附加的系统通知。**自己不 import electron**——
 * 窗口/通知/主窗定位都走注入的窄接口，测试用桩就能把整个状态机跑起来。
 *
 * 两条边界纪律：
 *   · **绝不碰主窗口**——卡片是它自己的 BrowserWindow，
 *     「在主窗口打开」是唯一例外，而且那是用户点了按钮之后的动作；
 *   · 「该不该响」全部委托 core 的纯函数，这里只做窗口与队列编排。
 */

import type { Db } from '@core/db.ts'
import type { ItemService } from '@core/service/items.ts'
import {
  addSnooze, addUnanswered, advancePending, cardItem, clearUnanswered,
  dueSnoozes, findDueReminders, findMissedReminders, loadPendingReminders,
  loadReminderSettings, markFired, markMorningShown, morningDue, morningSummary,
  putPending, dropPending, pruneUnanswered, removeSnooze, resolveSnooze, saveReminderSettings,
  snoozeLabel, unansweredIds,
  type MissedReminder, type PendingReminder, type ReminderCardView, type SnoozeOption,
} from '@core/reminders.ts'
import { businessDateTimeParts, normalizeReminderInstant } from '@core/domain/date.ts'
import { TYPE_LABEL, type ItemDomain } from '@core/types.ts'

/** 卡片窗的窄接口——真窗口在 reminder-window.ts，测试里是桩。 */
export interface CardWindowLike {
  isDestroyed(): boolean
  isVisible(): boolean
  show(): void
  /** 显示但不激活——弹卡绝不抢键盘焦点（返工 r1）。点击卡片才聚焦。 */
  showInactive(): void
  hide(): void
  focus(): void
  /** 实验报告：show() 之后要显式再调一次才可靠置顶 */
  setAlwaysOnTop(flag: boolean): void
  setBounds(b: { x: number; y: number; width: number; height: number }): void
  webContents: {
    send(channel: string, payload: unknown): void
    isLoading(): boolean
  }
}

/** 窗口工厂需要的回调面——加载完重推、报内容高度、被外部销毁。 */
export interface CardWinHandlers {
  onLoad(): void
  onHeight(px: number): void
  onClosed(): void
}

export interface ReminderDeps {
  db: Db
  /** 「完成」走 ItemService，时间线/事件照旧，不走旁门 */
  items: Pick<ItemService, 'toggleDone' | 'setPlanDate' | 'patch'>
  /** 懒建卡片窗；onClosed 是窗口被销毁（不是被 hide）时的通知 */
  createWin: (h: CardWinHandlers) => CardWindowLike
  /** 附加系统通知。点了把卡片叫到最前面（onClick 由服务给）。 */
  notify: (n: { title: string; body: string }, onClick: () => void) => void
  /** 在主窗口打开这件事：显示主窗并定位到那条（「在主窗口打开」的唯一例外）。 */
  focusItem: (itemId: string) => void
  /** 打开「我的一天」页（早上汇总卡片的按钮）。 */
  openMyDay: () => void
  /** 托盘「没回应」小点：传当前挂着的标记数 */
  trayDot: (count: number) => void
  /** 数据账本变了 → 让主窗口重拉（没回应小标等） */
  broadcast: () => void
  /** 主屏工作区——卡片钉右下角 */
  workArea: () => { x: number; y: number; width: number; height: number }
  /** 主窗当前主题偏好（'light' | 'dark' | 'system'）。每次弹卡都现读（r2-D4）。 */
  themePref?: () => string
  nowMs?: () => number
  /** 轮询周期。测试传 0 手动驱动 tick。 */
  pollMs?: number
}

/** 卡片右缘/下缘离工作区的距离（任务单 §3.1） */
export const CARD_EDGE = 16
/** 窗口四周给阴影留的透明出血。与 reminder.css 的 body margin 是同一个值，两边同步改。 */
export const CARD_BLEED = 12
/** 三种卡的宽度（v3 稿的 460/540/500），不含出血 */
const WIDTHS = { due: 460, missed: 540, morning: 500 } as const
/** 内容回报没到的首帧先按这个高度就位——真实高度一到就重摆，底部锚定不动 */
const DEFAULT_H = 320

type CardRequest =
  /* r2-D3：occurrence 键 = 事项 + 那一次的 remind_at。卡片显示期间提醒被改成
   * 新时刻时，旧 remindAt 的卡不该挡住新时刻入队。 */
  | { kind: 'due'; itemId: string; nth: number; remindAt: string }
  | { kind: 'missed'; rows: MissedReminder[] }
  | { kind: 'morning' }

interface Current {
  cardId: string
  req: CardRequest
  view: ReminderCardView
  width: number
  height: number
}

const DOMAIN_TEXT: Record<ItemDomain, string> = { work: '工程', daily: '日常' }

export class ReminderService {
  readonly #d: ReminderDeps
  #win: CardWindowLike | null = null
  #queue: CardRequest[] = []
  #current: Current | null = null
  #cardSeq = 0
  #stopped = false
  #pollTimer: ReturnType<typeof setInterval> | null = null
  #bootTimer: ReturnType<typeof setTimeout> | null = null
  readonly #invalidSeen = new Set<string>()

  constructor(deps: ReminderDeps) { this.#d = deps }

  #now(): number { return this.#d.nowMs?.() ?? Date.now() }

  /* ── 生命周期 ─────────────────────────────────────────────── */

  /** 启动：开机那次走 bootTick（先恢复 pending 账上的在响卡），然后周期轮询。 */
  start(bootDelayMs = 3000): void {
    this.#bootTimer = setTimeout(() => { this.bootTick() }, bootDelayMs)
    this.#bootTimer.unref?.()
    const pollMs = this.#d.pollMs ?? 30_000
    if (pollMs > 0) {
      this.#pollTimer = setInterval(() => { this.tick() }, pollMs)
      this.#pollTimer.unref?.()
    }
  }

  stop(): void {
    this.#stopped = true
    if (this.#bootTimer) clearTimeout(this.#bootTimer)
    if (this.#pollTimer) clearInterval(this.#pollTimer)
  }

  /** 启动那一次：先把上次没答完/还在队列的卡恢复出来，再跑常规收集。 */
  bootTick(): void {
    if (this.#stopped) return
    try {
      const db = this.#d.db
      const s = loadReminderSettings(db)
      const now = this.#now()
      /* pending 账上的条目 = 上次活着时正在响/排队的卡。
       * shown=0（入队未显示）与 shown≥1（显示着被关掉的）都重弹；
       * 已响满上限的直接转「没回应」，别再骚扰。 */
      for (const p of loadPendingReminders(db)) {
        const it = cardItem(db, p.itemId)
        if (!it || it.remindAt !== p.remindAt || it.status === 'DONE') {
          dropPending(db, p.itemId, p.remindAt)
          continue
        }
        if (p.shown >= s.renotifyMax) {
          dropPending(db, p.itemId, p.remindAt)
          addUnanswered(db, p.itemId, p.remindAt)
          continue
        }
        this.#queue.push({ kind: 'due', itemId: p.itemId, nth: Math.max(1, p.shown), remindAt: p.remindAt })
      }
      this.#syncTrayDot()
      /* 开机先收错过的：关机期间错过的不管多新鲜都进合并卡（§3.3）。
       * 先于 tick 的 due 收集——不然「昨晚的」会先被当成普通卡弹。 */
      this.#collectMissed(now)
      this.tick()
    } catch (e) {
      console.error('提醒启动收集出错：', e instanceof Error ? e.message : e)
    }
  }

  /** 收「错过了」的：7 天窗口、没弹过的聚合一张卡；只有 1 条且没做完就按普通卡弹。 */
  #collectMissed(now: number): void {
    const db = this.#d.db
    const missed = findMissedReminders(db, now, { onInvalid: (id, raw) => this.#logInvalid(id, raw) })
    if (missed.length === 0) return
    /* 先记账再弹——弹失败最坏漏一次，反了是每个周期骚扰一次 */
    for (const m of missed) markFired(db, m, now)
    const only = missed.length === 1 ? missed[0] : undefined
    if (only !== undefined && !only.done) {
      this.#enqueueDue(only.itemId)
    } else {
      this.#queue.push({ kind: 'missed', rows: missed })
    }
  }

  /** 每个轮询周期。收集顺序：错过的 → 到点的 → 稍后到点的 → 再响推进 → 早上汇总。 */
  tick(): void {
    if (this.#stopped) return
    try {
      const db = this.#d.db
      const now = this.#now()
      const s = loadReminderSettings(db)

      /* 0) 「没回应」失效清账（r2-D2）：remind_at 改了/清了、事项删了/做完了，
       *    把账真删掉并同步托盘小点 + 列表——两边读同一份账，不许各记一份。 */
      if (pruneUnanswered(db).length) {
        this.#syncTrayDot()
        this.#d.broadcast()
      }

      /* 1) 本会话内到点的（24h 宽限内、没弹过、没闭环）。
       *    **先记账再弹**，理由与旧调度器一致：弹失败最坏漏一次，
       *    顺序反了是每个周期骚扰一次。 */
      const due = findDueReminders(db, new Date(now).toISOString(), {
        nowMs: now, onInvalid: (id, raw) => this.#logInvalid(id, raw),
      })
      for (const r of due) {
        markFired(db, r, now)
        this.#enqueueDue(r.itemId)
      }

      /* 2) 错过的（7 天窗口、没弹过）。排在 due 后面：fresh 的刚被收走，
       *    进这里的是「睡过头错过的」和「错过时已闭环」的。
       *    每 tick 都查而不只是开机——睡眠几天再醒来也走这条兜住；
       *    reminder_fired 自己限流，不会重复进。 */
      this.#collectMissed(now)

      /* 3) 「稍后」到点的：账本先销，再按普通卡入队（次数重新算） */
      for (const e of dueSnoozes(db, now)) {
        removeSnooze(db, e.itemId)
        this.#enqueueDue(e.itemId)
      }

      /* 4) 再响推进：到点重弹，响满转「没回应」。
       *    转没回应的卡同时收掉——它是「不再响」，不是「挂着不动」；
       *    不收的话一张僵尸卡会把后面整个队列堵死。 */
      const adv = advancePending(db, now, s.renotifyEveryMin, s.renotifyMax)
      for (const itemId of adv.stale) this.#dropCardIfCurrent(itemId)
      for (const u of adv.unanswered) this.#dropCardIfCurrent(u.itemId)
      if (adv.stale.length || adv.unanswered.length) {
        this.#syncTrayDot()
        this.#d.broadcast()
      }
      for (const p of adv.ring) this.#reRing(p)

      /* 5) 早上汇总 */
      if (morningDue(db, now)) {
        markMorningShown(db, now)                     // 先记过再弹：弹失败不重复骚扰
        if (!this.#queue.some(q => q.kind === 'morning')
          && this.#current?.req.kind !== 'morning') {
          this.#queue.push({ kind: 'morning' })
        }
      }

      this.#pump()
    } catch (e) {
      /* 调度器炸了不能拖垮应用——附属功能不是主路径 */
      console.error('提醒调度出错：', e instanceof Error ? e.message : e)
    }
  }

  #logInvalid(itemId: string, raw: string): void {
    const key = `${itemId}@${raw}`
    if (this.#invalidSeen.has(key)) return
    this.#invalidSeen.add(key)
    console.warn(`提醒时间非法，跳过事项 ${itemId}：${raw}`)
  }

  /* ── 队列与弹出 ───────────────────────────────────────────── */

  /** 到点/稍后/补弹单条 → 普通卡。已在 pending 账上（在响或在排队）就不重复入队。
   *  去重键是「事项 + 那一次的 remind_at」（r2-D3）：卡显示期间提醒被改成新时刻
   *  时，旧时刻的 pending/卡片不挡新时刻入队——新提醒照常弹，旧卡顺手收掉。 */
  #enqueueDue(itemId: string): void {
    const it = cardItem(this.#d.db, itemId)
    if (!it || !it.remindAt) return
    const cur = this.#current
    const curDue = cur?.req.kind === 'due' ? cur.req : null
    const curSameItem = curDue?.itemId === itemId
    /* 当前卡/队列/pending 里同一条 remind_at 才算重复 */
    if (curDue?.itemId === itemId && curDue.remindAt === it.remindAt) return
    if (this.#queue.some(q => q.kind === 'due' && q.itemId === itemId && q.remindAt === it.remindAt)) return
    if (loadPendingReminders(this.#d.db).some(p => p.itemId === itemId && p.remindAt === it.remindAt)) return
    putPending(this.#d.db, { itemId, remindAt: it.remindAt, shown: 0, nextAtMs: 0 })
    this.#queue.push({ kind: 'due', itemId, nth: 1, remindAt: it.remindAt })
    /* 显示着的旧时刻卡作废——收掉它，让刚入队的新时刻立刻上位 */
    if (curSameItem) this.#dropCardIfCurrent(itemId)
  }

  /** 没理会到点重响：shown 已被 advancePending 推进过，卡片重新到最前面。 */
  #reRing(p: PendingReminder): void {
    const cur = this.#current
    /* 同一 occurrence（事项 + remind_at）才算「还在响的那张卡」 */
    if (cur?.req.kind === 'due' && cur.req.itemId === p.itemId && cur.req.remindAt === p.remindAt) {
      /* 卡片还显示着：换一帧（第 N 次）+ 叫到最前 */
      this.#showDue(cur, p.itemId, p.shown)
      return
    }
    /* 不在显示（开机恢复队列里、或夹在别的卡后面）——
     * 队列里有的原位换次数跟账对齐，没有的补排。 */
    const i = this.#queue.findIndex(q => q.kind === 'due' && q.itemId === p.itemId && q.remindAt === p.remindAt)
    if (i >= 0) this.#queue[i] = { kind: 'due', itemId: p.itemId, nth: p.shown, remindAt: p.remindAt }
    else this.#queue.push({ kind: 'due', itemId: p.itemId, nth: p.shown, remindAt: p.remindAt })
    this.#pump()
  }

  /** 事项失效了（改了提醒/做完/删了）且卡片正显示它 → 收掉，接着弹下一张。 */
  #dropCardIfCurrent(itemId: string): void {
    const cur = this.#current
    if (!cur || cur.req.kind !== 'due' || cur.req.itemId !== itemId) return
    this.#current = null
    this.#win?.hide()
    this.#push({ kind: 'none' })
    this.#pump()
  }

  #pump(): void {
    if (this.#current || this.#queue.length === 0 || this.#stopped) return
    const req = this.#queue.shift()!
    if (req.kind === 'due') {
      const it = cardItem(this.#d.db, req.itemId)
      /* 等待期间事项没了/提醒改了/做完了 → 跳过这张，顺带清掉它那一 occurrence 的在响账。
       * r2-D3：按入队时记下的 req.remindAt 比对——同事项换了时刻时，旧请求作废但不吞新账。 */
      if (!it || it.status === 'DONE' || !it.remindAt || it.remindAt !== req.remindAt
        || !loadPendingReminders(this.#d.db).some(p => p.itemId === req.itemId && p.remindAt === req.remindAt)) {
        dropPending(this.#d.db, req.itemId, req.remindAt)
        this.#pump()
        return
      }
      this.#showDue(null, req.itemId, req.nth)
      return
    }
    if (req.kind === 'missed') {
      /* 等待期里行可能已被删掉/做完——删的不进卡，做完的刷掉 done 标记 */
      const rows = req.rows.flatMap(r => {
        const it = cardItem(this.#d.db, r.itemId)
        return it === null ? [] : [{ ...r, done: it.status === 'DONE' }]
      })
      if (rows.length === 0) { this.#pump(); return }
      this.#show({
        kind: 'missed', cardId: this.#nextCardId(), rows,
      })
      return
    }
    this.#show({
      kind: 'morning', cardId: this.#nextCardId(),
      summary: morningSummary(this.#d.db, this.#now()),
      morningAt: loadReminderSettings(this.#d.db).morningAt,
    })
  }

  #nextCardId(): string { return `c${++this.#cardSeq}` }

  /** 弹/重弹一张普通提醒卡。cur 非空 = 同一张卡的再响换帧，不走隐藏-显示。 */
  #showDue(cur: Current | null, itemId: string, nth: number): void {
    const db = this.#d.db
    const now = this.#now()
    const s = loadReminderSettings(db)
    const it = cardItem(db, itemId)
    if (!it || !it.remindAt || it.status === 'DONE') {
      dropPending(db, itemId)
      if (cur) { this.#current = null; this.#win?.hide(); this.#push({ kind: 'none' }) }
      this.#pump()
      return
    }
    putPending(db, { itemId, remindAt: it.remindAt, shown: nth, nextAtMs: now + s.renotifyEveryMin * 60_000 })
    this.#show({
      kind: 'due', cardId: cur?.cardId ?? this.#nextCardId(), nth,
      moreCount: this.#queue.length,
      everyMin: s.renotifyEveryMin, maxTimes: s.renotifyMax,
      item: it, snooze: s.snooze.map(o => snoozeLabel(o, now)),
    })
  }

  /** 附加系统通知（r2-D6）：三类卡都发，标题口径固定；点击 = 卡片叫到最前。 */
  #notifyCard(view: ReminderCardView & { kind: Exclude<ReminderCardView['kind'], 'none'> }): void {
    const bring = (): void => { this.bringToFront() }
    if (view.kind === 'due') {
      const it = view.item
      const p = it.remindMs !== null ? businessDateTimeParts(it.remindMs) : null
      const hmText = p ? `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` : ''
      this.#d.notify(
        { title: it.text, body: `${hmText} · ${DOMAIN_TEXT[it.domain]} · ${TYPE_LABEL[it.type]}` },
        bring,
      )
      return
    }
    if (view.kind === 'missed') {
      const names = view.rows.slice(0, 3).map(r => r.text).join('、')
      this.#d.notify(
        {
          title: `错过了 ${view.rows.length} 条提醒`,
          body: view.rows.length > 3 ? `${names} 等` : names,
        },
        bring,
      )
      return
    }
    const s = view.summary
    const parts: string[] = []
    if (s.dueTodayCount > 0) parts.push(`${s.dueTodayCount} 件今天截止`)
    if (s.remindTimes.length > 0) parts.push(`${s.remindTimes.join('、')} 有提醒`)
    this.#d.notify(
      { title: `早上好，今天 ${s.todayCount} 件事`, body: parts.join('；') },
      bring,
    )
  }

  /** 把视图推给卡片窗并叫到最前面。**主窗口全程不碰**。 */
  #show(view: ReminderCardView & { kind: Exclude<ReminderCardView['kind'], 'none'> }): void {
    const prev = this.#current
    const req = prev?.cardId === view.cardId ? prev.req : this.#queueReqFor(view)
    this.#current = {
      cardId: view.cardId, req, view,
      width: WIDTHS[view.kind],
      /* 同一张卡再响：保留它已回报的高度，免得闪一下估计高 */
      height: prev?.cardId === view.cardId ? prev.height : 0,
    }
    const win = this.#ensureWin()
    this.#place(win)
    /* r2-D4：每次弹卡都把主窗当前主题偏好推下去——偏好中途改过也跟随 */
    this.#pushTheme()
    this.#push(view)
    /* 返工 r1：showInactive 不抢键盘焦点——用户正在别的软件里敲字时，
     * 弹卡不能吃他的输入。焦点由用户点击（或点系统通知）显式给出。 */
    if (!win.isVisible()) win.showInactive()
    /* 实验结论：show 之后必须显式再来一次，不然置顶在有些场景不生效 */
    win.setAlwaysOnTop(true)
    /* r2-D6：附加通知三类卡都发（开关在 #notifyCard 外面统一读） */
    if (loadReminderSettings(this.#d.db).osNotify) this.#notifyCard(view)
  }

  /** 主窗当前主题偏好推到卡片窗（r2-D4）。偏好变更时由 main 侧调它。 */
  pushTheme(): void { this.#pushTheme() }

  #pushTheme(): void {
    const win = this.#win
    if (!win || win.isDestroyed() || win.webContents.isLoading()) return
    win.webContents.send('reminder:theme', this.#d.themePref?.() ?? 'system')
  }

  /** 钉到工作区右下角：卡片右缘/下缘各留 EDGE，透明出血记在窗口尺寸里。 */
  #place(win: CardWindowLike): void {
    const cur = this.#current
    if (!cur) return
    const area = this.#d.workArea()
    const h = cur.height > 0 ? cur.height : DEFAULT_H
    win.setBounds({
      x: area.x + area.width - CARD_EDGE - cur.width - CARD_BLEED,
      y: area.y + area.height - CARD_EDGE - h + CARD_BLEED,
      width: cur.width + CARD_BLEED * 2,
      height: h,
    })
  }

  /** 视图 → 对应队列请求。missed/morning 已在 show 时从队列取走，这里只为 current 找 req。 */
  #queueReqFor(view: ReminderCardView): CardRequest {
    if (view.kind === 'due') return { kind: 'due', itemId: view.item.itemId, nth: view.nth, remindAt: view.item.remindAt }
    if (view.kind === 'missed') return { kind: 'missed', rows: view.rows }
    return { kind: 'morning' }
  }

  #push(view: ReminderCardView): void {
    const win = this.#win
    if (!win || win.isDestroyed()) return
    if (win.webContents.isLoading()) return      // onLoad 里会重推当前态
    win.webContents.send('reminder:card', view)
  }

  #ensureWin(): CardWindowLike {
    if (this.#win && !this.#win.isDestroyed()) return this.#win
    this.#win = this.#d.createWin({
      onLoad: () => { this.#pushTheme(); if (this.#current) this.#push(this.#current.view) },
      onHeight: (px) => this.setHeight(px),
      onClosed: () => {
        /* 窗口被销毁（Alt+F4 等外部路径）。「关掉卡片 = 知道了」：
         * 当前卡按 ack 收场，队列接着走。 */
        this.#win = null
        const cur = this.#current
        this.#current = null
        if (cur?.req.kind === 'due') dropPending(this.#d.db, cur.req.itemId)
        setTimeout(() => this.#pump(), 0)
      },
    })
    return this.#win
  }

  /** 内容高度回报（含四周出血，renderer 量的是整份文档）。
   *  底部锚定不动——长高往上长，不会跳位。 */
  setHeight(px: number): void {
    const cur = this.#current
    const win = this.#win
    if (!cur || !win || win.isDestroyed()) return
    const area = this.#d.workArea()
    const h = Math.max(CARD_BLEED * 2 + 60, Math.min(Math.ceil(px), area.height - CARD_EDGE * 2))
    if (h === cur.height) return
    cur.height = h
    this.#place(win)
  }

  /** 系统通知被点：把卡片叫到最前面并聚焦（不是开主窗）。
   *  这是用户主动点的通知——唯一允许抢键盘焦点的弹卡路径（返工 r1）。 */
  bringToFront(): void {
    const win = this.#win
    if (!win || win.isDestroyed() || !this.#current) return
    if (!win.isVisible()) win.show()
    win.setAlwaysOnTop(true)
    win.focus()
  }

  /* ── 门面：RPC 进来的口 ───────────────────────────────────── */

  /** 卡片窗启动时主动拉当前态（刷新/重载都靠它兜底）。 */
  state(): ReminderCardView {
    return this.#current?.view ?? { kind: 'none' }
  }

  /**
   * 卡片动作。陈旧 cardId（上一张卡的迟到点击）直接忽略——
   * 幂等，不报错，免得双击/连点把后续卡误操作掉。
   */
  act(input: { cardId: string; action: string; itemId?: string; option?: number; id?: string; planDate?: string | null; remindAt?: string | null }): { ok: boolean } {
    const cur = this.#current
    if (!cur || cur.cardId !== input.cardId) return { ok: true }
    const db = this.#d.db
    const now = this.#now()
    const s = loadReminderSettings(db)
    const done = (): { ok: boolean } => {
      this.#current = null
      this.#win?.hide()
      this.#push({ kind: 'none' })
      this.#pump()
      return { ok: true }
    }

    if (cur.req.kind === 'due' && cur.view.kind === 'due') {
      const itemId = cur.view.item.itemId
      switch (input.action) {
        case 'reschedule': {
          if (input.id !== itemId || input.planDate === undefined || input.remindAt === undefined) throw new Error('改日参数不完整')
          const it = cardItem(db, itemId)
          if (!it || !it.closable || it.status === 'DONE' || it.remindAt !== cur.view.item.remindAt) return { ok: false }
          const reminder = input.remindAt === null ? null : normalizeReminderInstant(input.remindAt)
          // 无改动的孤立提醒可以原样提交；清空计划却另带提醒的矛盾请求不能静默修正。
          const unchangedOrphan = it.planDate === null && reminder !== null && Date.parse(reminder) === Date.parse(it.remindAt!)
          if (input.planDate === null && reminder !== null && !unchangedOrphan) throw new Error('以后再说必须取消提醒')
          db.tx(() => {
            if (it.planDate !== input.planDate || (input.planDate === null && reminder === null && it.remindAt)) {
              this.#d.items.setPlanDate(itemId, input.planDate!)
            }
            const afterPlan = cardItem(db, itemId)!
            if ((afterPlan.remindAt ? Date.parse(afterPlan.remindAt) : null) !== (reminder ? Date.parse(reminder) : null)) {
              this.#d.items.patch(itemId, { remindAt: reminder })
            }
            dropPending(db, itemId)
            removeSnooze(db, itemId)
            clearUnanswered(db, [itemId])
          })
          this.#syncTrayDot()
          this.#d.broadcast()
          return done()
        }
        case 'done': {
          /* r2-D1：「完成」是设为完成，不是切换——点卡那一刻重查，
           * 显示期间已被主界面/同步完成的不许 toggle 回 OPEN。 */
          const it = cardItem(db, itemId)
          if (it && it.closable && it.status !== 'DONE') this.#d.items.toggleDone(itemId)
          dropPending(db, itemId)
          return done()
        }
        case 'snooze': {
          const opt: SnoozeOption | undefined = s.snooze[input.option ?? -1]
          if (!opt) return { ok: true }
          addSnooze(db, { itemId, untilMs: resolveSnooze(opt, now), remindAt: cur.view.item.remindAt })
          dropPending(db, itemId)
          return done()
        }
        case 'open':
          this.#d.focusItem(itemId)
          dropPending(db, itemId)
          return done()
        case 'ack':
        case 'close':
          dropPending(db, itemId)
          return done()
        default:
          return { ok: true }
      }
    }

    if (cur.req.kind === 'missed' && cur.view.kind === 'missed') {
      if (input.action === 'ackAll' || input.action === 'close') return done()
      const row = cur.view.rows.find(r => r.itemId === input.itemId)
      if (!row) return { ok: true }
      switch (input.action) {
        case 'done': {
          const it = cardItem(db, row.itemId)
          if (it && it.closable && it.status !== 'DONE') this.#d.items.toggleDone(row.itemId)
          break
        }
        case 'snooze': {
          const opt = s.snooze[input.option ?? -1]
          if (!opt) return { ok: true }
          addSnooze(db, { itemId: row.itemId, untilMs: resolveSnooze(opt, now), remindAt: row.remindAt })
          break
        }
        case 'ack':
          break
        default:
          return { ok: true }
      }
      /* 处理掉的行从卡上撤下；空了整卡收场 */
      const rows = cur.view.rows.filter(r => r.itemId !== row.itemId)
      if (rows.length === 0) return done()
      cur.view = { ...cur.view, rows }
      this.#push(cur.view)
      return { ok: true }
    }

    if (cur.req.kind === 'morning') {
      if (input.action === 'openMyDay') this.#d.openMyDay()
      if (input.action === 'ack' || input.action === 'close' || input.action === 'openMyDay') {
        return done()
      }
    }
    return { ok: true }
  }

  /** 设置视图：当前值 + 「稍后」可编辑的标签（r2：标签按当下时刻算） */
  settings(): unknown {
    const s = loadReminderSettings(this.#d.db)
    return { ...s, snoozeLabels: s.snooze.map(o => snoozeLabel(o, this.#now())) }
  }

  configure(patch: Record<string, unknown>): unknown {
    /* patch 字段由 rpc 层校验过形状；这里只做白名单搬运 */
    const next = {
      ...(typeof patch['renotifyEveryMin'] === 'number' ? { renotifyEveryMin: patch['renotifyEveryMin'] } : {}),
      ...(typeof patch['renotifyMax'] === 'number' ? { renotifyMax: patch['renotifyMax'] } : {}),
      ...(Array.isArray(patch['snooze']) ? { snooze: patch['snooze'] as SnoozeOption[] } : {}),
      ...(typeof patch['morningOn'] === 'boolean' ? { morningOn: patch['morningOn'] } : {}),
      ...(typeof patch['morningAt'] === 'string' ? { morningAt: patch['morningAt'] } : {}),
      ...(typeof patch['osNotify'] === 'boolean' ? { osNotify: patch['osNotify'] } : {}),
    }
    const after = saveReminderSettings(this.#d.db, next)
    return { ...after, snoozeLabels: after.snooze.map(o => snoozeLabel(o, this.#now())) }
  }

  unanswered(): string[] { return unansweredIds(this.#d.db) }

  /** 清标记：「打开这条」（带 ids）与托盘「看没回应的提醒」（不带 ids 全清）。 */
  clearUnanswered(input: { ids?: string[] }): { ok: boolean } {
    clearUnanswered(this.#d.db, input.ids)
    this.#syncTrayDot()
    this.#d.broadcast()
    return { ok: true }
  }

  #syncTrayDot(): void {
    this.#d.trayDot(unansweredIds(this.#d.db).length)
  }
}
