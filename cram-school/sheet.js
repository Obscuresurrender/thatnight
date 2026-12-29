// 手寫值班表：列印版面，以及從照片讀出打勾的格子。版面單位是 mm，列印和讀取共用同一組座標。
const FORM = { w: 285, h: 198, mark: 8, marks: [[6, 6], [279, 6], [279, 192], [6, 192]], // 四角定位方塊的中心，順時針
  code: { x: 192, y: 12, step: 4.6, size: 3.6 }, nameX: 12, x: 44, col: 8.2, y: 40, row: 11.4, rows: 12, bit: { x: 14.5, y: 8.7, step: 3.7, size: 2.7 } };
const WEEK0 = '2024-01-01'; // 星期一；週次從這天算起
const daysUTC = s => Date.UTC(...s.split('-').map((v, i) => i === 1 ? v - 1 : +v)) / 864e5;
const bits = (n, len) => Array.from({ length: len }, (_, i) => n >> (len - 1 - i) & 1);
const number = b => b.reduce((n, v) => n * 2 + v, 0);
const weekBits = w => [...bits(w, 10), ...bits((w * 37 + 11) % 64, 6)];                      // 週次＋檢查碼
const idBits = id => { const b = bits(id, 7); return [...b, 1 - b.reduce((a, v) => a + v) % 2]; }; // 老師編號＋奇同位

function formSVG(monday, teachers) {
  const F = FORM, right = F.x + F.col * 28, bottom = F.y + F.row * teachers.length, out = [];
  const box = (cx, cy, s) => `<rect x="${cx - s / 2}" y="${cy - s / 2}" width="${s}" height="${s}"/>`;
  const line = (x1, y1, x2, y2, w = .25) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#000" stroke-width="${w}"/>`;
  const text = (x, y, s, t, a = 'middle', w = 400) => `<text x="${x}" y="${y}" font-size="${s}" text-anchor="${a}" font-weight="${w}">${esc(t)}</text>`;
  out.push(...F.marks.map(m => box(...m, F.mark)), ...weekBits((daysUTC(monday) - daysUTC(WEEK0)) / 7).map((b, i) => b ? box(F.code.x + i * F.code.step, F.code.y, F.code.size) : ''));
  out.push(text(14, 14.5, 8, '講師值班表', 'start', 900), text(62, 14, 5.5, `${nice(monday)}到${nice(addDays(monday, 6))}`, 'start', 700));
  for (let d = 0; d < 7; d++) out.push(text(F.x + F.col * (d * 4 + 2), 28.5, 4.2, `${nice(addDays(monday, d))} ${DAYS[(d + 1) % 7]}`, 'middle', 700));
  SLOTS.forEach((s, i) => { const x = F.x + F.col * (i + .5); out.push(text(x, 34.6, 4, codeAt(s.slice(3)), 'middle', 700), text(x, 38.4, 2.5, s.slice(3))); });
  out.push(text(F.nameX + 2, 35, 4, '老師', 'start', 700));
  teachers.forEach((t, r) => {
    const y = F.y + F.row * r;
    out.push(text(F.nameX + 2, y + 5.6, 4.6, `${t.name}（${t.short}）`, 'start', 700), ...idBits(t.id).map((b, i) => b ? box(F.bit.x + i * F.bit.step, y + F.bit.y, F.bit.size) : ''));
  });
  for (let r = 0; r <= teachers.length; r++) out.push(line(F.nameX, F.y + F.row * r, right, F.y + F.row * r));
  for (let c = 0; c <= 28; c++) out.push(line(F.x + F.col * c, c % 4 ? 31 : 23.5, F.x + F.col * c, bottom, c % 4 ? .2 : .6));
  out.push(line(F.nameX, 23.5, right, 23.5, .6), line(F.nameX, 23.5, F.nameX, bottom, .6), line(F.nameX, bottom, right, bottom, .6));
  out.push(text(16, 184, 4, '可以值班的時段，請用深色筆在格子裡打勾或塗滿。畫錯不用擦，讀取後可以在電腦上修改。', 'start', 700),
    text(16, 190, 3.6, '四角的黑色方塊和小方格是讀取用的，請不要塗寫。拍照時整張紙都要入鏡，盡量拍正、光線均勻。', 'start'));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${F.w} ${F.h}">${out.join('')}</svg>`;
}

// 4 組對應點 → 透視變換（mm → 照片像素）
function homography(from, to) {
  const m = [];
  from.forEach(([x, y], i) => { const [u, v] = to[i]; m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]); });
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    if (Math.abs(m[c][c]) < 1e-9) return null;
    for (let r = 0; r < 8; r++) if (r !== c) { const k = m[r][c] / m[c][c]; for (let j = c; j < 9; j++) m[r][j] -= k * m[c][j]; }
  }
  const h = m.map((r, i) => r[8] / r[i]);
  return (x, y) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
}

// img: { data(RGBA), width, height } → { monday, rows: [{ id, ink: [28 格的筆跡比例] }], map }
function readSheet({ data, width: W, height: H }) {
  const gray = new Uint8Array(W * H), sum = new Float64Array((W + 1) * (H + 1)), dark = new Uint8Array(W * H);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0, row = 0; x < W; x++, i++) {
    row += gray[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
    sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + row;
  }
  const half = Math.round(Math.max(W, H) / 18); // 和周圍平均亮度比，才不受陰影影響
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.max(0, x - half), x1 = Math.min(W, x + half + 1), y0 = Math.max(0, y - half), y1 = Math.min(H, y + half + 1);
    const mean = (sum[y1 * (W + 1) + x1] - sum[y0 * (W + 1) + x1] - sum[y1 * (W + 1) + x0] + sum[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    dark[y * W + x] = gray[y * W + x] < mean * .8 ? 1 : 0;
  }
  // 找接近正方形的實心黑塊
  const seen = new Uint8Array(W * H), stack = new Int32Array(W * H), min = Math.max(W, H) / 110, max = Math.max(W, H) / 12, blobs = [];
  for (let s = 0; s < W * H; s++) if (dark[s] && !seen[s]) {
    let n = 0, top = 0, ax = W, bx = 0, ay = H, by = 0, sx = 0, sy = 0; stack[top++] = s; seen[s] = 1;
    while (top) {
      const i = stack[--top], x = i % W, y = (i - x) / W; n++; sx += x; sy += y;
      if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y;
      if (x && dark[i - 1] && !seen[i - 1]) seen[stack[top++] = i - 1] = 1; if (x < W - 1 && dark[i + 1] && !seen[i + 1]) seen[stack[top++] = i + 1] = 1;
      if (y && dark[i - W] && !seen[i - W]) seen[stack[top++] = i - W] = 1; if (y < H - 1 && dark[i + W] && !seen[i + W]) seen[stack[top++] = i + W] = 1;
    }
    const w = bx - ax + 1, h = by - ay + 1;
    if (w > min && h > min && w < max && h < max && w / h < 2 && h / w < 2 && n / (w * h) > .5) blobs.push({ x: sx / n, y: sy / n, n });
  }
  blobs.sort((a, b) => b.n - a.n).splice(16);
  const quads = [], len = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (let a = 0; a < blobs.length; a++) for (let b = a + 1; b < blobs.length; b++) for (let c = b + 1; c < blobs.length; c++) for (let d = c + 1; d < blobs.length; d++) {
    const q = [blobs[a], blobs[b], blobs[c], blobs[d]]; if (q[0].n > q[3].n * 4) continue;
    const cx = q.reduce((s, p) => s + p.x, 0) / 4, cy = q.reduce((s, p) => s + p.y, 0) / 4;
    q.sort((p, r) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(r.y - cy, r.x - cx));
    const area = Math.abs(q.reduce((s, p, i) => s + p.x * q[(i + 1) % 4].y - q[(i + 1) % 4].x * p.y, 0)) / 2, e = q.map((p, i) => len(p, q[(i + 1) % 4]));
    if (area > W * H * .06 && Math.max(e[0], e[2]) < 2 * Math.min(e[0], e[2]) && Math.max(e[1], e[3]) < 2 * Math.min(e[1], e[3])) quads.push({ q, area });
  }
  if (!quads.length) throw new Error('找不到四個角的黑色方塊。請把整張紙都拍進去，並避免反光或陰影蓋住四角。');
  quads.sort((a, b) => b.area - a.area);
  let blurred = 0;
  for (const { q } of quads) for (let turn = 0; turn < 4; turn++) { // 照片可能轉了 90 或 180 度
    const map = homography(FORM.marks, [0, 1, 2, 3].map(i => { const p = q[(i + turn) % 4]; return [p.x, p.y]; }));
    if (!map) continue;
    const fill = (cx, cy, w, h, n) => { let k = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const [x, y] = map(cx + w * ((i + .5) / n - .5), cy + h * ((j + .5) / n - .5)); k += dark[Math.round(y) * W + Math.round(x)] || 0; } return k / (n * n); };
    const bit = (cx, cy, s) => fill(cx, cy, s * .6, s * .6, 6) > .5 ? 1 : 0;
    const code = weekBits(0).map((_, i) => bit(FORM.code.x + i * FORM.code.step, FORM.code.y, FORM.code.size)), week = number(code.slice(0, 10));
    if (weekBits(week).join() !== code.join()) continue;
    const rows = []; let bad = 0;
    for (let r = 0; r < FORM.rows; r++) {
      const y = FORM.y + FORM.row * r, b = idBits(0).map((_, i) => bit(FORM.bit.x + i * FORM.bit.step, y + FORM.bit.y, FORM.bit.size)), id = number(b.slice(0, 7));
      if (!b.includes(1)) continue;
      if (idBits(id).join() !== b.join()) { bad = r + 1; break; }
      rows.push({ id, r, ink: SLOTS.map((_, c) => fill(FORM.x + FORM.col * (c + .5), y + FORM.row / 2, FORM.col * .72, FORM.row * .76, 30)) });
    }
    if (bad) { blurred = bad; continue; }
    if (rows.length) return { monday: addDays(WEEK0, week * 7), rows, map };
  }
  if (blurred) throw new Error(`第 ${blurred} 列的老師編號讀不清楚。請重拍一張更清楚的照片。`);
  throw new Error('讀不到表格上方的辨識碼。請確認這是系統印出的值班表，並重拍一張更清楚的照片。');
}
