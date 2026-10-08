import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarize, type SyncReport } from '../src/sync/engine.ts'
const RAW = 'INTERNAL ENGLISH RAW SQLITE_DIAGNOSTIC_143B'
const report = (patch: Partial<SyncReport> = {}): SyncReport => ({outcome:'SUCCESS',dryRun:false,peer:{} as never,
  ingest:null,uplink:null,downlink:null,pushed:false,acknowledgedDeliveryId:null,pendingDeliveryId:null,
  pendingAgeMs:0,pendingPuts:0,backlogCount:0,backlogTrusted:true,errors:[],startedMs:0,endedMs:143,...patch})
test('失败与跳过摘要不透传错误原文', () => {
  for (const outcome of ['FAILURE','SKIPPED'] as const) assert.ok(!summarize(report({outcome,errors:[RAW]})).includes(RAW))
})
test('检查完成和暂缓发送使用定稿，内部词与批次ID不进摘要', () => {
  const text = summarize(report({dryRun:true,gatedCount:2,pendingDeliveryId:RAW,pendingPuts:3,pendingAgeMs:7200000,backlogCount:4}))
  assert.match(text,/检查完成/);assert.match(text,/2 条改动暂缓发送/)
  assert.match(text,/2 小时/);assert.match(text,/3 次/);assert.match(text,/4 条/)
  assert.doesNotMatch(text,/dry-run|受门控|摄取|下行|畸形|ms|SQLITE_DIAGNOSTIC/)
})
