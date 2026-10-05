import type { MethodDef } from './rpc.ts'
import { object, str, oneOf } from './validate.ts'
import { recognizeCaptureAi } from './capture/ai.ts'
import { captureSignal } from './capture/request-signal.ts'
import type { CaptureSide } from './capture/parse.ts'

export const CAPTURE_AI_METHODS: Record<string, MethodDef> = {
  'capture.recognize': {
    permission: 'local-only', kind: 'read',
    parse: object({ text: str({ min: 1, max: 16000 }), side: oneOf(['work', 'daily', 'all'] as const) }),
    run: (svc, p: { text: string; side: CaptureSide }) => {
      const now = Date.now()
      return recognizeCaptureAi(p, svc.ai, () => svc.items.list()
        .filter(it => it.status !== 'DONE' && it.createdAtMs >= now - 60 * 86400000 && (p.side === 'all' || it.domain === p.side))
        .toSorted((a, b) => b.createdAtMs - a.createdAtMs).slice(0, 200).map(it => ({ id: it.id, title: it.text })), now, captureSignal())
    },
  },
}
