import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { openDb } from '../src/db.ts'
import { makeV1Db, V2_SCHEMA } from './v1-db.ts'

const V3_SCHEMA = readFileSync(new URL('../schema/003-frozen-v3.sql', import.meta.url), 'utf8')
export const WAL_IDS = ['wal-only-1', 'wal-only-2', 'wal-only-3']

export function startWalProcess(path: string, mode: 'crash' | 'read' | 'write' | 'idle', version = 3): Promise<ChildProcess> {
  const insert = `INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms${version >= 2 ? ',domain' : ''}) VALUES(?,'WORK_TASK','OPEN',?,'2026-10-17',1,2,3${version >= 2 ? ",'daily'" : ''})`
  const code = `
    import { openDb } from ${JSON.stringify(new URL('../src/db.ts', import.meta.url).href)};
    const db = openDb(process.argv[1]);
    db.exec('PRAGMA wal_autocheckpoint=0');
    if (process.argv[2] === 'crash') {
      for (const id of ${JSON.stringify(WAL_IDS)}) db.run(
        ${JSON.stringify(insert)}, id, '日志独有数据：'+id);
      db.run("INSERT INTO meta(k,v) VALUES('wal_only_meta','最近几天的修改')");
    } else {
      db.exec('BEGIN');
      db.get('SELECT COUNT(*) FROM items');
      if(process.argv[2] === 'idle') db.exec('ROLLBACK');
    }
    process.on('message', command => {
      db.exec(command === 'write' ? 'ROLLBACK;BEGIN IMMEDIATE' : 'ROLLBACK');
      process.send(command);
    });
    process.send('ready');
    setInterval(()=>{},1000);
  `
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, path, mode], {
      windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let stderr = ''
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.once('error', reject)
    child.once('exit', exitCode => reject(new Error(`夹具子进程提前退出 ${exitCode}: ${stderr}`)))
    child.once('message', () => resolve(child))
  })
}

export function walProcessCommand(child: ChildProcess, command: 'write' | 'rollback'): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('message', () => resolve())
    child.send(command, error => { if (error) reject(error) })
  })
}

export async function killWalProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolve => { child.once('close', () => resolve()); child.kill('SIGKILL') })
}

export async function makeCrashedWalFixture(path: string, version: 1 | 2 | 3): Promise<void> {
  if (version === 1) makeV1Db(path)
  else {
    const db = openDb(path)
    try { db.exec(version === 2 ? V2_SCHEMA : V3_SCHEMA) } finally { db.close() }
  }
  await killWalProcess(await startWalProcess(path, 'crash', version))
}
