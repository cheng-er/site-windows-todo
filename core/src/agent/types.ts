/** 设置页只接收状态，不传出口令、请求参数或业务数据。 */
export interface AgentAccessLog {
  atMs: number
  method: string
  actor: { client?: string; session?: string; opId?: string }
  durationMs: number
  code: string
}

export interface AgentAccessStatus {
  enabled: boolean
  running: boolean
  port: number | null
  lastError: string | null
  lastAccess: AgentAccessLog | null
  todayCalls: number
  logs: AgentAccessLog[]
}

export interface AgentConnectionConfig {
  claudeCode: string
  codex: string
}
