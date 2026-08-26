/* 托盘图标 —— **本文件由 `node build/make-icons.mjs` 生成，不要手改。**
 *
 * 内联成 base64 PNG 而不是放资源文件：打包只把 `dist/**` 收进 asar，
 * 资源目录不进去；常量则天然跟着代码走，开发态与打包态没有差别。
 *
 * **不要改回 SVG。** Electron 的 `nativeImage` 只解 PNG 与 JPEG——
 * SVG 的 data URL 进去出来是 `isEmpty=true`、尺寸 `0×0`，托盘就是一片空白。
 * 那个坑踩过一次，图标空白了整整一个阶段没人发现。
 */

export const TRAY_ICON_PNG_BASE64: Record<'idle' | 'syncing' | 'failed', string> = {
  idle: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAeUlEQVR42sWTwQnAIAxFne/fnSj3uJVbOENGSEmpIKKxxZYG/kXyXkBjABB2Et4WJAACQCeRq2coSA7YJ40E8kAgI4ELEdGZ5uy+gJnVKue8FvSTKlxK0RjjWmBTrAx04LnAGg2oNYH9O6gSB9ZPnnF7kbZX+Z/feADx94YekjVnUwAAAABJRU5ErkJggg==',
  syncing: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAfklEQVR42mNQyX/AQAlmoLYB/Sr5D96r5D/4jwO/h6rBakA/Ho3ouB+bAe9JMOA9NgPwasqY8wqMkcSIN6Bs6Zv/ILD70lfCBqDbBNN87cnP/0YVjwgbALIFBEAa8WjGbQBIIUgDDODQjD8MYIbg0fyfJtFIcUKiOCkPTG4EAP2CEj8eR9fWAAAAAElFTkSuQmCC',
  failed: 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAkklEQVR42mO45urKQALuv+bq+h6KQWwGUjX/R8P9uGz4TyR+T8gGkgx4T4YBKF7Aq/hxff3/O3FxKJrRAxGn5qfd3f9B4NPRo8jiDFgNANkEwuiav9+58/9mYCBhA0C2gABIIx7NuA0AKQRpgAEcmnEbgGwIHs1YDSApAWEzgJSE1I/NAGKS8ntkzaRmJqyYYgMAhUIQKmjuVY4AAAAASUVORK5CYII=',
}
