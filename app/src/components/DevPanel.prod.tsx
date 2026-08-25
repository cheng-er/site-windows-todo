/* 生产构建时替换掉真正的 DevPanel（见 vite.config.ts 的 alias）。
 *
 * 为什么要有这个空壳，而不是只靠 `import.meta.env.DEV &&` 的条件渲染：
 * 条件渲染能保证它**不显示**，但 lazy 仍会产出一个 2 KB 的孤儿 chunk
 * 随包发出去（实测过：`dist/renderer/assets/DevPanel-*.js`）。
 * 永远不会被取，但「正式版里躺着一份调试面板代码」以后会变成
 * 「为什么发出去的应用里有个隐藏调试面板」。构建期换成空壳，给个确定答案。
 */
export function DevPanel(): null { return null }
