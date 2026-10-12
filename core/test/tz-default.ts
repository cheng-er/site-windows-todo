/* core 测试的默认时区（1.4.5）：`npm test` 用 `node --import` 预加载。
 *
 * 业务日跟随本机时区以后，测试结果会随机器时区变；默认固定东八区，
 * 老测试里写死的 +08:00 断言原样成立。外部已设 TZ 时以外部为准
 * （抽查：PowerShell 里 `$env:TZ='America/Los_Angeles'; npm test`；Git Bash 会吞掉 TZ）。
 *
 * node:test 每个测试文件是独立子进程，子进程继承这里设好的环境变量。
 * 需要别的时区的测试在文件内显式设 `process.env.TZ`，结束时还原成之前的显式值——
 * 不能用 `delete` 还原（不会回到系统时区），也不能设成 ''（会变成 UTC）。
 * 与 vitest.config.ts 顶部同一默认值。
 */
process.env.TZ ??= 'Asia/Shanghai'

export {}
