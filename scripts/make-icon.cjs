// Renders assets/icon.svg to PNGs with Electron's own browser engine and packs them into a
// Windows .ico (PNG-compressed entries) and a Mac .icns. Run with: electron scripts/make-icon.cjs
// No extra packages needed.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
// Mac icon: entry type → pixels. (ic11–ic14 are the sharp "Retina" versions of 16, 32, 128 and 256.)
const ICNS = [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]];
const RENDER = [...new Set([...SIZES, ...ICNS.map(([, px]) => px)])];

function buildIco(pngs) {
  // ICONDIR (6 bytes) + one ICONDIRENTRY (16 bytes) per image, then the PNG data.
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2); // palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

function buildIcns(pngs) {
  // "icns" + total length, then per image: 4-letter type + entry length (both big-endian) + PNG data.
  const entries = ICNS.map(([type, px]) => {
    const data = pngs.find((p) => p.size === px).data;
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'ascii');
  header.writeUInt32BE(8 + entries.reduce((n, e) => n + e.length, 0), 4);
  return Buffer.concat([header, ...entries]);
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(root, 'assets', 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const pngs = [];
  for (const size of RENDER) {
    const b64 = await win.webContents.executeJavaScript(`
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = c.height = ${size};
          const ctx = c.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, ${size}, ${size});
          resolve(c.toDataURL('image/png').split(',')[1]);
        };
        img.onerror = reject;
        img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
      })`);
    pngs.push({ size, data: Buffer.from(b64, 'base64') });
  }
  fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), buildIco(pngs.filter((p) => SIZES.includes(p.size))));
  fs.writeFileSync(path.join(root, 'assets', 'icon.icns'), buildIcns(pngs));
  fs.writeFileSync(path.join(root, 'assets', 'icon.png'), pngs.find((p) => p.size === 256).data);
  console.log(`icon.ico (${SIZES.join(', ')} px), icon.icns (up to 1024 px) and icon.png written`);
  app.quit();
});
