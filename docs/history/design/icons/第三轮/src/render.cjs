// 隐藏窗口渲染：SVG → PNG（按目标像素栅格化），以及把对比页分块截图供自查。不上屏、不抢焦点。
// 用法：electron render.cjs <jobs.json>
// jobs.json：[{type:'svg', svg, out, size}] 或 [{type:'page', html, outPrefix, width, tile}]
const { app, BrowserWindow } = require('electron');
const fs = require('fs');

app.disableHardwareAcceleration();

async function renderSvgs(win, jobs) {
  for (const j of jobs) {
    const svg = fs.readFileSync(j.svg, 'utf8');
    const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
    const data = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image(); img.src = ${JSON.stringify(url)}; await img.decode();
      const c = document.createElement('canvas'); c.width = c.height = ${j.size};
      c.getContext('2d').drawImage(img, 0, 0, ${j.size}, ${j.size});
      return c.toDataURL('image/png');
    })()`);
    fs.writeFileSync(j.out, Buffer.from(data.split(',')[1], 'base64'));
  }
}

async function shootPage(j) {
  const tile = j.tile || 1000;
  const win = new BrowserWindow({ show: false, width: j.width, height: tile, useContentSize: true, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(j.html);
  await new Promise((r) => setTimeout(r, 400));
  const h = await win.webContents.executeJavaScript('document.documentElement.scrollHeight');
  let n = 0;
  for (let y = 0; y < h; y += tile) {
    await win.webContents.executeJavaScript(`window.scrollTo(0, ${y})`);
    await new Promise((r) => setTimeout(r, 150));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(`${j.outPrefix}-${String(++n).padStart(2, '0')}.png`, img.toPNG());
  }
  win.destroy();
}

app.whenReady().then(async () => {
  try {
    const jobs = JSON.parse(fs.readFileSync(process.argv[process.argv.length - 1], 'utf8'));
    const svgJobs = jobs.filter((j) => j.type === 'svg');
    if (svgJobs.length) {
      const win = new BrowserWindow({ show: false, width: 300, height: 300, webPreferences: { backgroundThrottling: false } });
      await win.loadURL('about:blank');
      await renderSvgs(win, svgJobs);
      win.destroy();
    }
    for (const j of jobs.filter((x) => x.type === 'page')) await shootPage(j);
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
