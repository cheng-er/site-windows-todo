import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative } from 'node:path'

const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

/* **构建产物的 Content-Security-Policy（Electron 安全清单第 7 条）。**
 *
 * 打包态页面走 file://，没有响应头可设，Electron 文档给的办法就是 `<meta http-equiv>`；
 * 远程访问时同一份 dist/renderer 经 HTTPS 静态提供，meta 同样生效。两种载入方式下
 * 'self' 都指页面自己的来源（file: 本地文件 / 远程服务的同源）。
 *
 * 逐项依据（按 app/src 实际用到的资源核过）：
 *   · script-src 'self'：只有 Vite 产出的外链模块脚本，无内联脚本、无 eval、无 Worker。
 *   · style-src 'unsafe-inline'：React 的 style 属性与少量内联样式。
 *   · img-src data:：Vite 把小图标内联成 data:，CSS 的 mask-image 也是 data: SVG。
 *   · img-src / connect-src photo:：照片走自定义协议（main/src/photo-protocol.ts 的
 *     PHOTO_SCHEME，bypassCSP=false），失败诊断还会 fetch 一次 photo://。
 *   · connect-src 'self'：远程页面同源 fetch /api/* 与 EventSource /api/events。
 *   · blob: 只用于 <a download> 下载（不受 img-src / connect-src 管），所以不放行。
 *
 * 只在 build 注入：开发态 Vite 与 React Refresh 要插内联脚本。
 * 自带更严 CSP 的页面（default-src 'none'）保持原样，不再叠加第二条。 */
const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: photo:",
  "connect-src 'self' photo:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

function rendererCsp(): Plugin {
  return {
    name: 'renderer-csp-meta',
    apply: 'build',
    transformIndexHtml(html) {
      if (/http-equiv=["']Content-Security-Policy["']/i.test(html)) return html
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: RENDERER_CSP }, injectTo: 'head-prepend' }]
    },
  }
}

/* **渲染进程的实际入包模块清单**（W4 第三方许可声明）。
 *
 * 只在 build 生效：vite 的产物里每个 chunk 都记着 moduleIds，这里只挑
 * node_modules 下的路径，写成 dist/meta/vite-modules.json 给
 * build/third-party-notices.mjs 解析包名。路径转成相对仓库根、正斜杠——
 * 既避免把本机绝对路径写进构建副产物，也让同一份仓库在不同机器上生成同样的清单。
 * 只写 meta，不改 bundles、不额外产出 chunk。 */
function rendererModulesMeta(): Plugin {
  return {
    name: 'renderer-modules-meta',
    apply: 'build',
    generateBundle(_options, bundle) {
      const modules = new Set<string>()
      for (const item of Object.values(bundle)) {
        if (item.type !== 'chunk') continue
        for (const id of item.moduleIds) {
          /* 虚拟模块 id 的前缀是真 NUL（\0），不是两个可见字符。
           * 必须在 node_modules / 绝对路径判定之前去掉，否则相对形式被当非包、
           * 绝对形式的包目录带 NUL——两种都会让下游读不到真实包目录。 */
          const clean = id.replace(/^\0+/, '').replaceAll('\\', '/').split('?')[0]!.split('#')[0]!
          if (!clean.includes('node_modules/')) continue
          modules.add((isAbsolute(clean) ? relative(at('./'), clean) : clean).replaceAll('\\', '/'))
        }
      }
      const dir = at('./dist/meta')
      mkdirSync(dir, { recursive: true })
      writeFileSync(at('./dist/meta/vite-modules.json'),
        JSON.stringify([...modules].toSorted(), null, 2) + '\n', 'utf8')
    },
  }
}

export default defineConfig(({ command }) => ({
  root: 'app',
  // 打包后 renderer 走 file://，绝对路径会 404。必须相对。
  base: './',
  plugins: [react(), rendererCsp(), ...(command === 'build' ? [rendererModulesMeta()] : [])],
  /* **`define` 必须在顶层，不能塞进 `resolve`。**
   * 放错地方时 vite 不报错也不生效——产物里留着字面的 `__APP_VERSION__`，
   * 界面显示「开发中」。**静默失效比报错难查。** */
  define: {
    /* 版本号从 package.json 读，构建期注入。
     * 界面上手写的版本号迟早和实际发布的对不上，那种不一致查起来很浪费时间。 */
    __APP_VERSION__: JSON.stringify(
      JSON.parse(readFileSync(at('./package.json'), 'utf8')).version as string),
  },
  resolve: {
    alias: [
      { find: '@core', replacement: at('./core/src') },

      /* **生产构建把 DevPanel 换成空壳**（`docs/architecture/01-架构-进程分工与传输壳.md` §5.4：调试面板仅开发模式）。
       *
       * 只靠 `import.meta.env.DEV && <DevPanel/>` 的条件渲染不够：
       * 它能保证不显示，但 lazy 仍会产出一个永远不会被取的孤儿 chunk 随包发出去
       * （实测：`dist/renderer/assets/DevPanel-*.js`，2 KB）。
       * 「正式版里躺着一份调试面板代码」以后会变成
       * 「为什么发出去的应用里有个隐藏调试面板」。构建期换掉，给个确定答案。 */
      /* 生产构建把三样开发件换成空壳：调试面板 · 假数据后端 · 假数据本身。
       *
       * 只靠 `import.meta.env.DEV` 的条件分支不够——模块照样进 bundle。
       * 实测过：不换的话生产包里能搜到「必失败」（NET_LABEL）和
       * 一个 2 KB 的 DevPanel 孤儿 chunk。 */
      ...(command === 'build'
        ? [{
            /* 必须锚定**整个说明符**。只写 `/\/components\/DevPanel$/` 的话，
             * `'./components/DevPanel'` 里开头那个 `.` 不在匹配范围内会被留下，
             * 与绝对路径拼成 `.D:\...`，报「文件名、目录名或卷标语法不正确」。 */
            find: /^\.\/components\/DevPanel$/,
            replacement: at('./app/src/components/DevPanel.prod.tsx'),
          }, {
            find: /^\.\/mock-transport$/,
            replacement: at('./app/src/lib/mock-transport.prod.ts'),
          }, {
            find: /^\.\.\/mock\/data$/,
            replacement: at('./app/src/mock/data.prod.ts'),
          }]
        : []),
    ],
  },
  build: {
    outDir: at('./dist/renderer'),
    /* 提醒卡片窗是第二个页面（批次 6）：main 在 dev 态载 `${DEV_URL}/reminder.html`，
     * 打包态载 dist/renderer/reminder.html。两个入口共用一份依赖。 */
    rollupOptions: {
      input: {
        main: at('./app/index.html'),
        reminder: at('./app/reminder.html'),
        /* 桌面组件独立页面，载法同提醒卡片窗 */
        widget: at('./app/widget.html'),
      },
    },
    emptyOutDir: true,
    /* **生成 sourcemap，但不打进安装包。**
     * `electron-builder.yml` 里排除了 `*.map`（asar 因此小了一大截）。
     * 留着生成是为了能在本地对着 `dist/renderer` 调打包态的问题——
     * 那时 map 就在旁边。
     *
     * 副作用是打包后的 js 里留着一行指向不存在的 `.map` 的注释，
     * devtools 会 404 一次。**这是已知且可接受的**，不要因为看到那个 404
     * 就把这里改成 false，或者把 `*.map` 加回安装包。 */
    sourcemap: true,
  },
  server: { port: 5173, strictPort: true },
}))
