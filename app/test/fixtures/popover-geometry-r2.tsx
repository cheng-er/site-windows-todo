import { useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Popover } from '../../src/components/Popover'
import { FilterPopover } from '../../src/components/FilterPopover'
import { DatePanel } from '../../src/components/DatePanel'
import { ItemMenu, SEP } from '../../src/components/ItemMenu'
import '../../src/styles/tokens.css'
import '../../src/styles/app.css'
import '../../src/styles/views.css'
import '../../src/styles/shapes.css'
import '../../src/styles/v3.css'
import '../../src/styles/date-panel.css'

export function Fixture() {
  const [mode, setMode] = useState('')
  const [anchor, setAnchor] = useState<DOMRect | HTMLElement>(new DOMRect())
  const liveAnchor = useRef<HTMLButtonElement>(null)
  const close = () => setMode('')
  useLayoutEffect(() => {
    Object.assign(window, {
      openGeometry: (next: string, left: number, top: number) => {
        flushSync(() => setMode(''))
        flushSync(() => { setAnchor(new DOMRect(left, top, 0, 0)); setMode(next) })
      },
      updateAnchorSame: () => {
        if (anchor instanceof DOMRect) {
          flushSync(() => setAnchor(new DOMRect(anchor.left, anchor.top, anchor.width, anchor.height)))
        }
      },
      openLiveGeometry: (next: string) => {
        flushSync(() => setMode(''))
        flushSync(() => { setAnchor(liveAnchor.current!); setMode(next) })
      },
    })
  }, [anchor])
  const actions = [SEP, ...Array.from({ length: 14 }, (_, i) => ({ key: String(i), label: `合成操作 ${i}`, run: close }))]
  return <>
    <button ref={liveAnchor} id="live-anchor" style={{ position: 'fixed', left: 'calc(100vw - 500px)', top: 'calc(100vh - 100px)', width: 40, height: 24 }}>锚点</button>
    {mode === 'filter' && <Popover anchor={anchor} width={300} onClose={close}>
      <FilterPopover filter={{}} tags={['合成标签']} onChange={() => {}} onSave={() => {}} onClear={() => {}} />
    </Popover>}
    {mode === 'date' && <Popover anchor={anchor} width={300} className="dp-pop" onClose={close}>
      <DatePanel item={{ myDayDate: null, dueAt: null, remindAt: null }} onCommit={() => true} onCancel={close} />
    </Popover>}
    {(mode === 'row' || mode === 'batch') && anchor instanceof DOMRect && <ItemMenu x={anchor.left} y={anchor.top}
      above={mode === 'batch'} title="合成事项" actions={actions} onClose={close} />}
  </>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
