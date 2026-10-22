/* W2-笔记服务：在这里创建服务并返回；main.ts 不需要改。 */
import type { ExtraServices, ExtraWiringDeps } from './extra-wiring.ts'

export function createNoteServices(_deps: ExtraWiringDeps): ExtraServices {
  return { services: {}, revision: () => 0 }
}
