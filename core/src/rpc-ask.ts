import type { MethodDef } from './rpc.ts'
import { object, str, oneOf, optional, bool } from './validate.ts'
import { captureSignal } from './capture/request-signal.ts'
import { askRun } from './ask/run.ts'
import type { AskInput } from './ask/contracts.ts'

export const ASK_METHODS: Record<string, MethodDef> = {
  'ask.run': {
    permission: 'local-only', kind: 'read',
    parse: object({ text: str({ min: 1, max: 16000, pattern: /\S/ }), side: oneOf(['work', 'daily', 'all'] as const), expand: optional(bool()), searchOnly: optional(bool()) }),
    run: (svc, p: AskInput) => askRun(p, svc.items, svc.ai, Date.now(), captureSignal()),
  },
}
