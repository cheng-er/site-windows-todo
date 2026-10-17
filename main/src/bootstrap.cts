/* Enable the cache before requiring the large bundle, so its compilation is cached too. */
const { app } = require('electron') as typeof import('electron')
const { enableCompileCache } = require('node:module') as typeof import('node:module')
const { join } = require('node:path') as typeof import('node:path')
const { configureUserData } = require('./user-data.ts') as typeof import('./user-data.ts')
const { checkShotDebugIsolation } = require('./capture-shot-debug.ts') as typeof import('./capture-shot-debug.ts')

configureUserData(app, process.env)
if (checkShotDebugIsolation(app)) {
  const result = enableCompileCache(join(app.getPath('userData'), 'node-compile-cache'))
  if (result.message) console.warn('Node compile cache:', result.message)
  module.exports = require('./main-runtime.cjs')(require)
} else {
  app.quit()
}
