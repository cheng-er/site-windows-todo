/* W2-工程：在这里创建服务并返回；main.ts 不需要改。 */
import type { ExtraServices, ExtraWiringDeps } from './extra-wiring.ts'
import { ProjectService } from '../../core/src/service/projects.ts'

export function createProjectServices(deps: ExtraWiringDeps): ExtraServices {
  const projects = new ProjectService(deps)
  return { services: { projects }, revision: () => projects.revision }
}
