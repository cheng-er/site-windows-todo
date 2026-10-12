/* sync:check —— 以 SYNCCHECK=1 启动开发态，跑一轮同步试跑明细就退。
 *
 * 为什么不用 cross-env：依赖表里没有它，而设一个环境变量不需要引入新依赖；
 * 在本进程直接置位再 import dev.mjs，Electron 子进程经 process.env 原样继承。 */
process.env.SYNCCHECK = '1'
await import('./dev.mjs')
