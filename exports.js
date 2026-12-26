function whatsappText(v, link) {
  const lines = [`*${v.title}*`];
  if (v.details) lines.push(v.details);
  lines.push('');
  v.confirmed.forEach((e, i) => lines.push(`${i + 1}. ${e.name}`));
  // Show open places the way people do in WhatsApp lists (skipped for huge limits).
  if (v.limit && v.limit <= 100)
    for (let i = v.confirmed.length; i < v.limit; i++) lines.push(`${i + 1}. `);
  if (v.waitlist.length) {
    lines.push('', '*Waitlist*');
    v.waitlist.forEach((e, i) => lines.push(`${i + 1}. ${e.name}`));
  }
  lines.push('', `Join or edit your entry: ${link}`);
  return lines.join('\n');
}

// A leading = + - @ would run as a formula in Excel or Sheets.
const cell = (v) => {
  let s = String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

function csv(v) {
  const rows = [['Position', 'Status', 'Name', 'Joined at (UTC)']];
  v.confirmed.forEach((e, i) => rows.push([i + 1, 'Confirmed', e.name, e.joinedAt]));
  v.waitlist.forEach((e, i) => rows.push([i + 1, 'Waitlist', e.name, e.joinedAt]));
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

module.exports = { whatsappText, csv };
