/**
 * 可折叠的一段。
 *
 * 用原生 `<details>` 而不是自己管 open 状态：键盘、读屏、右键「全部展开」
 * 都是浏览器自带的，自己实现一份只会少几样。
 * 折起来时内容仍在 DOM 里——这也让测试能照常断言文案，不必先展开。
 */
export function Fold({ summary, children, open = false }: {
  summary: React.ReactNode
  children: React.ReactNode
  open?: boolean
}) {
  return (
    <details className="set-fold" open={open}>
      <summary className="set-fold-summary">{summary}</summary>
      {children}
    </details>
  )
}
