import { useContext } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { TbContext } from './TbContext'

/**
 * 标题栏带（v4 §5.2）：`<header class="tb">` 由 App 渲染，各页把自己的
 * tb-title / tb-sub / tb-tools 放进 `<TbSlot>`，由这里传送过去。
 * 页面卸载或详情变化时对应内容自然消失——内容属于当前页，不存在两个页抢一条带。
 */
export function TbSlot({ children }: { children: ReactNode }) {
  const host = useContext(TbContext)
  return host ? createPortal(children, host) : null
}
