import { createContext } from 'react'

/** 标题栏带宿主（v4 S2）：页头经 TbSlot 传送进 .tb。 */
export const TbContext = createContext<HTMLElement | null>(null)
