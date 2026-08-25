/* 让 TS 认得 `import initSql from '../schema/001-init.sql'`。
 * 实际的文本内联由 esbuild 的 loader 做（build/esbuild.mjs 里 '.sql': 'text'）。
 * 之所以内联而不是运行时 readFile：打包后 schema 在 asar 里，
 * 内联成字符串就完全不用操心路径与 asar 解包。 */
declare module '*.sql' {
  const sql: string
  export default sql
}
