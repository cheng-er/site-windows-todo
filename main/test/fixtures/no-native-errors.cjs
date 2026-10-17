// 隐藏 Electron 测试必须先装保护；异常/弹框请求均以失败退出，绝不显示原生对话框。
const { app, dialog } = require('electron')
const fatal = error => {
  process.stderr.write(`隐藏测试禁止原生错误框：${String(error?.stack ?? error)}\n`)
  app.exit(2)
}
process.on('uncaughtException', fatal)
process.on('unhandledRejection', fatal)
dialog.showErrorBox = (title, content) => fatal(`${title}: ${content}`)
dialog.showMessageBox = async () => { fatal('showMessageBox'); return { response: 0, checkboxChecked: false } }
dialog.showMessageBoxSync = () => { fatal('showMessageBoxSync'); return 0 }
