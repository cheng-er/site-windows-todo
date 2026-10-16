import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { testTempDir } from './temp-dir-node.ts'
import { openDb } from '../src/db.ts'
import { openAppDb, NotAppDatabaseError, SchemaVersionError, EXPECTED_SCHEMA_VERSION, type OpenAppDbOptions } from '../src/open-app-db.ts'

const SQL = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const scratch = () => testTempDir(join(tmpdir(), 'p143b-r4-'))
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
const backups = (dir: string) => readdirSync(dir).filter(n => /^data\.db\.空库-.+\.bak$/.test(n))

// 只在模块副本插停车点，PRAGMA、初始化 SQL 和事务均使用生产实现。
async function crash(stage: 'after-pragmas' | 'before-commit', legacy: boolean) {
  const dir = scratch(), modules = join(dir, 'modules'), path = join(dir, 'data.db'), signal = join(dir, 'ready')
  mkdirSync(modules)
  const dbSource = readFileSync(new URL('../src/db.ts', import.meta.url), 'utf8')
  const park = "writeFileSync(process.env.CRASH_SIGNAL!, 'ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);"
  writeFileSync(join(modules, 'db.ts'), "import { writeFileSync } from 'node:fs'\n" + dbSource
    .replace('  return db', `  if (!readOnly && process.env.CRASH_STAGE === 'after-pragmas') { ${park} }\n  return db`)
    .replace("raw.exec(txDepth === 0 ? 'COMMIT' : `RELEASE ${name}`)",
      `if (txDepth === 0 && process.env.CRASH_STAGE === 'before-commit') { ${park} }\n        raw.exec(txDepth === 0 ? 'COMMIT' : \`RELEASE \${name}\`)`))
  copyFileSync(new URL('../src/open-app-db.ts', import.meta.url), join(modules, 'open-app-db.ts'))
  const entry = legacy
    ? `import {openDb} from ${JSON.stringify(pathToFileURL(join(modules, 'db.ts')).href)}; const db=openDb(process.argv[1]); db.tx(()=>db.exec(${JSON.stringify(SQL)}));`
    : `import {openAppDb} from ${JSON.stringify(pathToFileURL(join(modules, 'open-app-db.ts')).href)}; openAppDb(process.argv[1],${JSON.stringify(SQL)});`
  const child = spawn(process.execPath, ['--input-type=module', '-e', entry, path], {
    env: { ...process.env, CRASH_STAGE: stage, CRASH_SIGNAL: signal }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', b => { stderr += b.toString() })
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', reject); child.once('close', () => resolve())
  })
  try {
    const deadline = Date.now() + 10000
    while (!existsSync(signal)) {
      assert.ok(child.exitCode === null && Date.now() < deadline, `停车点未到达：${stderr}`)
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  } finally { child.kill('SIGKILL'); await closed }
  return { dir, path }
}

for (const stage of ['after-pragmas', 'before-commit'] as const) {
  test(`r4 首建${stage}真实强杀：data.db未发布，重开清理临时库并进入首次使用`, async () => {
    const { dir, path } = await crash(stage, false)
    assert.equal(existsSync(path), false, '建库完成关闭前不得发布data.db')
    assert.ok(readdirSync(dir).some(n => n.startsWith('data.db.creating-')))
    const result = openAppDb(path, SQL)
    try {
      assert.equal(result.fresh, true)
      assert.equal(result.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 0)
      assert.equal(result.schemaVersion, EXPECTED_SCHEMA_VERSION)
    } finally { result.db.close() }
    assert.deepEqual(readdirSync(dir).filter(n => n.startsWith('data.db.creating-')), [])
    const reopened = openAppDb(path, SQL)
    try { assert.equal(reopened.fresh, false) } finally { reopened.db.close() }
  })
  test(`r4 旧首建${stage}真实强杀：零表空库备份原字节，重开首次使用`, async () => {
    const { dir, path } = await crash(stage, true)
    const original = sha(path)
    assert.ok(statSync(path).size > 0)
    const probe = openDb(path, { readonly: true, immutable: !existsSync(path + '-wal') })
    assert.deepEqual(probe.all("SELECT name FROM sqlite_master WHERE type='table'"), [])
    probe.close()
    const sidecars = Object.fromEntries(['-wal', '-shm'].filter(s => existsSync(path + s)).map(s => [s, sha(path + s)]))
    const result = openAppDb(path, SQL)
    try {
      assert.equal(result.fresh, true)
      assert.equal(result.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 0)
    } finally { result.db.close() }
    assert.equal(backups(dir).length, 1)
    const backup = join(dir, backups(dir)[0]!)
    assert.equal(sha(backup), original, '空库原字节完整保留')
    for (const [suffix, hash] of Object.entries(sidecars)) assert.equal(sha(backup + suffix), hash)
  })
}

test('r4 初始化失败不发布data.db，重试正常首次使用；外部零表库保留原字节并记录日志', () => {
  const dir = scratch(), path = join(dir, 'data.db')
  assert.throws(() => openAppDb(path, SQL + '; INVALID SQL').db.close(), /syntax/i)
  assert.equal(existsSync(path), false)
  const db = openDb(path); db.exec('PRAGMA journal_mode=DELETE'); db.close()
  const original = sha(path), messages: unknown[][] = [], warn = console.warn
  console.warn = (...args) => { messages.push(args) }
  try { const result = openAppDb(path, SQL); assert.equal(result.fresh, true); result.db.close() }
  finally { console.warn = warn }
  const backup = join(dir, backups(dir)[0]!)
  assert.equal(sha(backup), original)
  assert.ok(messages.flat().join(' ').includes(backup))
})

test('r4 启动只清理严格命名格式的普通临时文件，近似名称与目录原样保留', () => {
  const dir = scratch(), path = join(dir, 'data.db'), uuid = '12345678-1234-4234-8234-123456789abc'
  for (const s of ['', '-wal', '-shm', '-journal']) writeFileSync(`${path}.creating-${uuid}${s}`, 'abandoned')
  const protectedNames = ['data.db.creating-not-ours', `other.db.creating-${uuid}`, `data.db.creating-${uuid}.bak`]
  for (const n of protectedNames) writeFileSync(join(dir, n), 'keep')
  const folder = `data.db.creating-22345678-1234-4234-8234-123456789abc`
  mkdirSync(join(dir, folder))
  openAppDb(path, SQL).db.close()
  for (const s of ['', '-wal', '-shm', '-journal']) assert.equal(existsSync(`${path}.creating-${uuid}${s}`), false)
  for (const n of protectedNames) assert.equal(readFileSync(join(dir, n), 'utf8'), 'keep')
  assert.ok(statSync(join(dir, folder)).isDirectory())
})

for (const kind of ['external', 'v2', 'meta-only', 'v3'] as const) {
  test(`r4 发布前目标被${kind}抢先创建：无覆盖，重新按已有库判定且原字节不变`, () => {
    const dir = scratch(), path = join(dir, 'data.db')
    let before = ''
    const opts = { beforePublish: (temp: string) => {
      assert.equal(existsSync(path), false)
      const candidate = openDb(temp, { readonly: true, immutable: true })
      try { assert.equal(candidate.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v, String(EXPECTED_SCHEMA_VERSION)) }
      finally { candidate.close() }
      const winner = openDb(path)
      winner.exec(kind === 'v3' ? SQL : kind === 'external' ? 'CREATE TABLE external(id TEXT)' :
        `CREATE TABLE meta(k TEXT,v TEXT); INSERT INTO meta VALUES('schema_version','${kind === 'v2' ? 2 : EXPECTED_SCHEMA_VERSION}');${kind === 'v2' ? 'CREATE TABLE items(id TEXT);' : ''}`)
      winner.exec('PRAGMA journal_mode=DELETE'); winner.close(); before = sha(path)
    } } as OpenAppDbOptions
    if (kind === 'v3') {
      const result = openAppDb(path, SQL, opts)
      try { assert.equal(result.fresh, false) } finally { result.db.close() }
    } else {
      assert.throws(() => openAppDb(path, SQL, opts).db.close(), kind === 'v2' ? SchemaVersionError : NotAppDatabaseError)
      assert.equal(sha(path), before)
    }
    assert.ok(before, '发布前竞态钩子必须执行')
    assert.deepEqual(readdirSync(dir), ['data.db'])
  })
}
