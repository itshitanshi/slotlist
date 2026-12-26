// Draws the list on a canvas and wraps the page images in a small PDF.
// The browser does the text rendering, so Hindi, Tamil, emoji etc. come out correctly.
function downloadPdf(view) {
  const W = 1240, H = 1754, M = 100, STEP = 48;
  const rows = [];
  view.confirmed.forEach((e, i) => rows.push([`${i + 1}. ${e.name}`]));
  if (view.waitlist.length) {
    rows.push(['']);
    rows.push(['Waitlist', true]);
    view.waitlist.forEach((e, i) => rows.push([`${i + 1}. ${e.name}`]));
  }
  const pages = [];
  let ctx, canvas, y;
  const font = (size, bold) => (ctx.font = `${bold ? 'bold ' : ''}${size}px system-ui, sans-serif`);
  function newPage() {
    canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000'; y = M + 40;
    pages.push(canvas);
  }
  function write(text, size = 30, bold = false) {
    if (y > H - M) newPage();
    font(size, bold);
    ctx.fillText(text, M, y, W - 2 * M);
    y += Math.max(STEP, size * 1.5);
  }
  newPage();
  write(view.title, 48, true);
  if (view.details) write(view.details, 28);
  write(`${view.confirmed.length} confirmed${view.limit ? ` of ${view.limit} slots` : ''}`, 28);
  y += 24;
  rows.forEach(([text, bold]) => write(text, 30, bold));

  const enc = new TextEncoder();
  const chunks = [], offsets = [];
  let size = 0;
  const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); size += b.length; };
  const obj = (n, body) => { offsets[n] = size; add(`${n} 0 obj\n`); body(); add('\nendobj\n'); };
  add('%PDF-1.4\n');
  obj(1, () => add('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`));
  pages.forEach((c, i) => {
    const n = 3 + i * 3;
    const jpg = Uint8Array.from(atob(c.toDataURL('image/jpeg', 0.92).split(',')[1]), (ch) => ch.charCodeAt(0));
    const draw = 'q 595 0 0 842 0 0 cm /P Do Q';
    obj(n, () => add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /P ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`));
    obj(n + 1, () => add(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    obj(n + 2, () => {
      add(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
      add(jpg); add('\nendstream');
    });
  });
  const xref = size, count = offsets.length;
  add(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) add(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  add(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);

  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(chunks, { type: 'application/pdf' }));
  a.download = `signup-${view.id}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
