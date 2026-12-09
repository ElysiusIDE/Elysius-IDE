'use strict';
// Draws the app icon (build/icon.png and build/icon.ico) with Electron itself, so nothing else is needed.
// Usage: npx electron tools/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<rect x="16" y="16" width="480" height="480" rx="104" fill="#07110c"/>
<rect x="16" y="16" width="480" height="480" rx="104" fill="none" stroke="#1b4630" stroke-width="8"/>
<g fill="none" stroke="#00ff9d" stroke-width="30" stroke-linecap="round" stroke-linejoin="round">
<path d="M326 150H202v212h124"/><path d="M202 256h104"/></g>
<circle cx="372" cy="150" r="17" fill="#00ff9d"/></svg>`;

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:transparent">${SVG}</body>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  const out = path.join(__dirname, '..', 'build'); fs.mkdirSync(out, { recursive: true });
  const png = img.toPNG();
  fs.writeFileSync(path.join(out, 'icon.png'), png);
  // An .ico may hold PNG images: 256 px (and the 48 and 32 px sizes Explorer asks for).
  const sizes = [256, 48, 32, 16]; const images = sizes.map((s) => img.resize({ width: s, height: s, quality: 'best' }).toPNG());
  const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((s, i) => { const e = 6 + 16 * i; head[e] = s === 256 ? 0 : s; head[e + 1] = s === 256 ? 0 : s; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(images[i].length, e + 8); head.writeUInt32LE(offset, e + 12); offset += images[i].length; });
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([head, ...images]));
  console.log('icon written to build/');
  app.quit();
});
