/* AI 接口层 · 预设表（P2 第 1 条 · 任务单 §2.4）
 *
 * 预设只是模板：名称、格式、默认地址；推荐模型名只给 DeepSeek。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { PRESETS, providerFromPreset } from '../src/ai/presets.ts'

describe('预设表', () => {
  test('至少包含任务单列出的 12 家', () => {
    const ids = PRESETS.map(p => p.id)
    for (const id of [
      'deepseek', 'kimi', 'qwen', 'zhipu', 'doubao', 'openai', 'gemini',
      'claude', 'openrouter', 'siliconflow', 'ollama', 'lmstudio',
    ]) assert.ok(ids.includes(id), `缺少预设 ${id}`)
  })

  test('第一个是 DeepSeek', () => {
    assert.equal(PRESETS[0]?.id, 'deepseek')
  })

  test('id 不重复', () => {
    assert.equal(new Set(PRESETS.map(p => p.id)).size, PRESETS.length)
  })

  test('只有 Claude 走 anthropic 格式，其余都是 openai 兼容', () => {
    for (const p of PRESETS) {
      assert.equal(p.format, p.id === 'claude' ? 'anthropic' : 'openai', p.id)
    }
  })

  test('地址要么留空，要么是 http(s) 且不带结尾斜杠', () => {
    for (const p of PRESETS) {
      if (p.baseUrl === '') continue
      assert.match(p.baseUrl, /^https?:\/\/[^\s]+[^/]$/, p.id)
    }
  })

  test('只有 DeepSeek 带推荐模型名', () => {
    for (const p of PRESETS) {
      if (p.id === 'deepseek') assert.deepEqual(p.models, ['deepseek-flash', 'deepseek-v4-pro'])
      else assert.deepEqual(p.models, [], p.id)
    }
  })

  test('DeepSeek 按用途推荐：快的用 flash，深的用 pro；其余预设没有推荐', () => {
    for (const p of PRESETS) {
      if (p.id === 'deepseek') assert.deepEqual(p.suggest, { fast: 'deepseek-flash', deep: 'deepseek-v4-pro' })
      else assert.equal(p.suggest, undefined, p.id)
    }
  })

  test('不再推荐已停用或已退役的旧名', () => {
    const all = PRESETS.flatMap(p => [...p.models, ...Object.values(p.suggest ?? {})])
    for (const old of ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash']) assert.ok(!all.includes(old), old)
  })

  test('预设里不带 key', () => {
    for (const p of PRESETS) assert.equal('apiKey' in p, false, p.id)
  })
})

describe('providerFromPreset', () => {
  test('按预设生成 ProviderConfig，key 由调用方给', () => {
    const p = providerFromPreset('deepseek', { apiKey: 'sk-x' })
    assert.deepEqual(p, {
      id: 'deepseek', name: 'DeepSeek', format: 'openai',
      baseUrl: 'https://api.deepseek.com', apiKey: 'sk-x',
    })
  })

  test('可以指定 id，便于同一家配两套', () => {
    const p = providerFromPreset('claude', { id: 'claude-2' })
    assert.equal(p?.id, 'claude-2')
    assert.equal(p?.format, 'anthropic')
    assert.equal(p?.apiKey, undefined)
  })

  test('未知预设返回 null', () => {
    assert.equal(providerFromPreset('nope'), null)
  })
})
