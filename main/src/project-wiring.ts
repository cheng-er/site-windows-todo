/* W2-工程：在这里创建服务并返回；main.ts 不需要改。 */
import type { ExtraServices, ExtraWiringDeps } from './extra-wiring.ts'

export function createProjectServices(_deps: ExtraWiringDeps): ExtraServices {
  return { services: {}, revision: () => 0 }
}
