/* 乐观更新的缓存操作 —— 三个纯函数
 *
 * 抽出来的理由：这是整条数据链路里**最容易写错、又最难在界面上看出来**的一段。
 * 做成纯函数就能在没有 DOM、没有 Electron、没有数据库的情况下把并发场景摆开验
 * （`core/test/optimistic.test.ts`）。
 *
 * `app/src/lib/queries.ts` 的 TanStack Query hook 调的就是这三个。
 *
 * ## 核心约束：**不许用整份快照回滚**
 *
 * TanStack Query 官方的乐观更新示例是「onMutate 存整份快照，onError 整份还原」。
 * 那个写法在并发下会互相误伤：
 *
 *   A 先发（快照 S0）→ B 后发（快照 S0+A）→ B 成功、A 失败
 *   → A 的 onError 把缓存还原成 S0 → **B 的成功结果被一起抹掉**
 *
 * 用户看到的是「我明明改成功了，它自己变回去了」，而且只在手快的时候出现。
 * 原型手写的那套 `setItems(before)` 是同一个毛病（`docs/architecture/01-架构-进程分工与传输壳.md` §3.4 点名）。
 *
 * 所以这里三个函数**都只按 id 定点操作**，一律不整份替换。
 */

import type { Item } from './types.ts'

/** 乐观更新：把 `ids` 里的条目替换成预测值。缓存里没有的 id 直接忽略。 */
export function applyOptimistic(
  cache: readonly Item[],
  ids: readonly string[],
  predict: (it: Item) => Item,
): Item[] {
  const set = new Set(ids)
  return cache.map(it => (set.has(it.id) ? predict(it) : it))
}

/**
 * 失败回滚：**只**把 `prev` 里记着的那几条改回去。
 *
 * 缓存里的其他条目一律不动——那可能是并发的另一笔刚成功的结果。
 */
export function rollback(cache: readonly Item[], prev: ReadonlyMap<string, Item>): Item[] {
  if (prev.size === 0) return cache as Item[]
  return cache.map(it => prev.get(it.id) ?? it)
}

/**
 * 成功对账：用 main 返回的**权威 Item** 覆盖。
 *
 * 为什么不能就用乐观预测：版本戳由 main 铸造（`01-架构` §3.1 的硬约束），
 * renderer 算的那个只是显示用的占位。不对账的话，界面上的戳和同步侧发出去的
 * 会是两个值——那种不一致只在同步接上之后才发作。
 *
 * 缓存里没有的条目**不凭空插入**：它可能刚被别处删掉了，插回来会让删除看起来没生效。
 */
export function reconcile(cache: readonly Item[], authoritative: readonly Item[]): Item[] {
  if (authoritative.length === 0) return cache as Item[]
  const byId = new Map(authoritative.map(it => [it.id, it]))
  return cache.map(it => byId.get(it.id) ?? it)
}
