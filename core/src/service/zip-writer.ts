import { createReadStream } from 'node:fs'
import type { Stats } from 'node:fs'
import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createDeflateRaw, createInflateRaw, crc32 } from 'node:zlib'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

// ZIP32 保留 0xffffffff 给 ZIP64；同时限制总输入量，避免高压缩率掩盖超过 4 GiB。
const LIMIT = 0xffff_ffff
const FLAG = 0x0808 // UTF-8 + data descriptor
const sizeError = (): Error => new Error('数据包达到 4 GiB 或 ZIP32 边界，当前不支持 ZIP64；请分开保留数据库与照片')
const fail = (): never => { throw new Error('ZIP 回读核对失败：目录、CRC 或 SHA256 不一致') }
export interface ZipEntry { path: string; bytes: number; sha256: string; crc: number; compressedBytes: number; offset: number }

export class ZipWriter {
  readonly #file: FileHandle
  readonly #path: string
  readonly #entries: ZipEntry[] = []
  #position = 0
  #inputBytes = 0
  #closed = false
  private constructor(file: FileHandle, path: string) { this.#file = file; this.#path = path }
  static async create(path: string): Promise<ZipWriter> { return new ZipWriter(await open(path, 'wx'), path) }
  async #write(bytes: Buffer): Promise<void> {
    if (this.#position + bytes.length >= LIMIT) throw sizeError()
    let done = 0
    while (done < bytes.length) {
      const { bytesWritten } = await this.#file.write(bytes, done, bytes.length - done, this.#position)
      if (bytesWritten === 0) throw new Error('ZIP 写入未完成')
      done += bytesWritten; this.#position += bytesWritten
    }
  }
  async addFile(path: string, source: string, validate?: (file: FileHandle, opened: Stats) => Promise<void>): Promise<ZipEntry> {
    const file = await open(source, 'r')
    try {
      const before = await file.stat()
      if (!before.isFile()) throw new Error(`不是普通文件：${path}`)
      // 在写入 ZIP 条目前核验实际句柄；通过后只从此句柄流式读取。
      await validate?.(file, before)
      if (before.size >= LIMIT || this.#inputBytes + before.size >= LIMIT) throw sizeError()
      const result = await this.#add(path, file.createReadStream({ autoClose: false }), before.size)
      const after = await file.stat()
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || result.bytes !== before.size) throw new Error(`导出期间文件发生变化：${path}`)
      return result
    } finally { await file.close() }
  }
  async addBuffer(path: string, bytes: Buffer): Promise<ZipEntry> {
    const { Readable } = await import('node:stream')
    return this.#add(path, Readable.from([bytes]), bytes.length)
  }
  async #add(path: string, source: NodeJS.ReadableStream, size: number): Promise<ZipEntry> {
    if (this.#closed) throw new Error('ZIP 已关闭')
    if (this.#entries.length >= 65_534 || this.#inputBytes + size >= LIMIT) throw sizeError()
    if (!path || path.includes('\\') || path.includes('\0') || path.startsWith('/') || path.split('/').some(p => !p || p === '.' || p === '..') || /^[a-z]:/i.test(path)) throw new Error('ZIP 路径不合法')
    if (this.#entries.some(e => e.path === path)) throw new Error(`ZIP 路径重复：${path}`)
    const name = Buffer.from(path, 'utf8')
    if (name.length > 65_535) throw new Error('ZIP 文件名过长')
    const offset = this.#position
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50); head.writeUInt16LE(20, 4)
    head.writeUInt16LE(FLAG, 6); head.writeUInt16LE(8, 8); head.writeUInt16LE(33, 12); head.writeUInt16LE(name.length, 26)
    await this.#write(head); await this.#write(name)
    let crc = 0; let bytes = 0
    const hash = createHash('sha256')
    const meter = new Transform({ transform(chunk: Buffer, _enc, callback) {
      bytes += chunk.length
      if (bytes >= LIMIT) { callback(sizeError()); return }
      crc = crc32(chunk, crc); hash.update(chunk); callback(null, chunk)
    } })
    const start = this.#position
    const sink = new Writable({ write: (chunk: Buffer, _enc, callback) => { void this.#write(chunk).then(() => callback(), callback) } })
    await pipeline(source, meter, createDeflateRaw(), sink)
    if (bytes !== size) throw new Error(`导出期间文件大小发生变化：${path}`)
    const compressedBytes = this.#position - start
    const descriptor = Buffer.alloc(16); descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(crc, 4)
    descriptor.writeUInt32LE(compressedBytes, 8); descriptor.writeUInt32LE(bytes, 12); await this.#write(descriptor)
    const entry = { path, bytes, crc, compressedBytes, sha256: hash.digest('hex'), offset }
    this.#inputBytes += bytes; this.#entries.push(entry)
    return entry
  }
  async finish(): Promise<ZipEntry[]> {
    const start = this.#position
    for (const e of this.#entries) {
      const name = Buffer.from(e.path, 'utf8'); const head = Buffer.alloc(46)
      head.writeUInt32LE(0x02014b50); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6)
      head.writeUInt16LE(FLAG, 8); head.writeUInt16LE(8, 10); head.writeUInt16LE(33, 14)
      head.writeUInt32LE(e.crc, 16); head.writeUInt32LE(e.compressedBytes, 20); head.writeUInt32LE(e.bytes, 24)
      head.writeUInt16LE(name.length, 28); head.writeUInt32LE(e.offset, 42)
      await this.#write(head); await this.#write(name)
    }
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50)
    end.writeUInt16LE(this.#entries.length, 8); end.writeUInt16LE(this.#entries.length, 10)
    end.writeUInt32LE(this.#position - start, 12); end.writeUInt32LE(start, 16)
    await this.#write(end); await this.#file.sync(); await this.close()
    await verifyZip(this.#path, this.#entries)
    return this.#entries.map(e => ({ ...e }))
  }
  async close(): Promise<void> { if (!this.#closed) { this.#closed = true; await this.#file.close() } }
}

/** 独立从磁盘回读中央目录及每个压缩数据流，不信任写入器的内存目录。 */
export async function verifyZip(path: string, expected: readonly ZipEntry[]): Promise<void> {
  const file = await open(path, 'r')
  const read = async (at: number, length: number): Promise<Buffer> => {
    const b = Buffer.alloc(length); let n = 0
    while (n < length) { const r = await file.read(b, n, length - n, at + n); if (!r.bytesRead) fail(); n += r.bytesRead }
    return b
  }
  try {
    const size = (await file.stat()).size
    if (size < 22) fail()
    const end = await read(size - 22, 22)
    if (end.readUInt32LE() !== 0x06054b50 || end.readUInt32LE(4) !== 0 || end.readUInt16LE(20) !== 0 || end.readUInt16LE(8) !== expected.length || end.readUInt16LE(10) !== expected.length) fail()
    const directoryStart = end.readUInt32LE(16)
    if (directoryStart + end.readUInt32LE(12) !== size - 22) fail()
    let pos = directoryStart; let dataEnd = 0
    for (const e of expected) {
      const head = await read(pos, 46)
      if (head.readUInt32LE() !== 0x02014b50 || head.readUInt16LE(8) !== FLAG || head.readUInt16LE(10) !== 8 || head.readUInt16LE(30) !== 0 || head.readUInt16LE(32) !== 0 || head.readUInt16LE(34) !== 0) fail()
      const name = await read(pos + 46, head.readUInt16LE(28)); pos += 46 + name.length
      const offset = head.readUInt32LE(42); const compressed = head.readUInt32LE(20); const bytes = head.readUInt32LE(24); const expectedCrc = head.readUInt32LE(16)
      if (name.toString('utf8') !== e.path || offset !== e.offset || offset !== dataEnd || compressed !== e.compressedBytes || bytes !== e.bytes || expectedCrc !== e.crc) fail()
      const local = await read(offset, 30)
      if (local.readUInt32LE() !== 0x04034b50 || local.readUInt16LE(6) !== FLAG || local.readUInt16LE(8) !== 8 || local.readUInt16LE(26) !== name.length || local.readUInt16LE(28) !== 0 || !(await read(offset + 30, name.length)).equals(name)) fail()
      const start = offset + 30 + name.length; dataEnd = start + compressed + 16
      if (compressed === 0 || dataEnd > directoryStart) fail()
      const descriptor = await read(start + compressed, 16)
      if (descriptor.readUInt32LE() !== 0x08074b50 || descriptor.readUInt32LE(4) !== expectedCrc || descriptor.readUInt32LE(8) !== compressed || descriptor.readUInt32LE(12) !== bytes) fail()
      let crc = 0; let count = 0; const hash = createHash('sha256')
      const sink = new Writable({ write(chunk: Buffer, _enc, cb) {
        count += chunk.length
        if (count > bytes) { cb(new Error('ZIP 解压大小不一致')); return }
        crc = crc32(chunk, crc); hash.update(chunk); cb()
      } })
      try { await pipeline(createReadStream(path, { start, end: start + compressed - 1 }), createInflateRaw(), sink) }
      /* 内层 zlib/流错误的原文（英文诊断）不进抛出消息——外层按固定句归类（I01）。 */
      catch (error) { console.error('ZIP 解压核对原始诊断：', error); throw new Error('ZIP 解压核对失败', { cause: error }) }
      if (count !== bytes || crc !== expectedCrc || hash.digest('hex') !== e.sha256) fail()
    }
    if (pos !== size - 22 || dataEnd !== directoryStart) fail()
  } finally { await file.close() }
}
