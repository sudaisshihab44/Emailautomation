// Turns an uploaded file into text or rows: Excel workbooks (.xlsx) and the text formats Excel and Google Sheets save.
import zlib from 'node:zlib';

const MAX = 60e6; // unpacked size of one part, so a tiny file cannot fill the memory
const NOT_EXCEL = 'it is not an Excel workbook or CSV file. Save it as .xlsx or CSV and try again.';
const plainXml = s => s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (_, h, d, n) => {
  if (n) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()];
  const c = parseInt(h ?? d, h ? 16 : 10); return c <= 0x10FFFF ? String.fromCodePoint(c) : '';
});
// Phonetic hints (rPh) are not part of the cell's text.
const texts = xml => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)</g)].map(m => plainXml(m[1])).join('');

function unzip(buf) {
  let end = buf.length - 22; const stop = Math.max(0, end - 65535);
  while (end >= stop && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < stop || end < 0) throw new Error('the file is damaged or not complete. Save it again and retry.');
  const parts = new Map(); let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error(NOT_EXCEL);
    const name = buf.readUInt16LE(at + 28);
    parts.set(buf.toString('utf8', at + 46, at + 46 + name).replace(/\\/g, '/').toLowerCase(), { method: buf.readUInt16LE(at + 10), size: buf.readUInt32LE(at + 20), start: buf.readUInt32LE(at + 42) });
    at += 46 + name + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return { names: [...parts.keys()], read(name) {
    const p = parts.get(name); if (!p) return '';
    const from = p.start + 30 + buf.readUInt16LE(p.start + 26) + buf.readUInt16LE(p.start + 28), raw = buf.subarray(from, from + p.size);
    if (p.method === 0) return raw.toString('utf8');
    return zlib.inflateRawSync(raw, { maxOutputLength: MAX }).toString('utf8');
  } };
}

function sheetRows(xml, shared) {
  const rows = [];
  for (const [, body] of xml.matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)) {
    const row = []; let next = 0;
    for (const [, attrs, inner = ''] of (body ?? '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = /\br="([A-Z]{1,3})\d*"/.exec(attrs)?.[1], type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const i = ref ? [...ref].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : next; next = i + 1;
      const v = /<(?:\w+:)?v(?:\s[^>]*)?>([^<]*)</.exec(inner)?.[1] ?? '';
      const text = (type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? texts(inner) : type === 'e' ? '' : plainXml(v)).trim();
      if (text) row[Math.min(i, 100)] = text; // column 101 and later make the "more than 100 columns" error
    }
    if (row.length) rows.push(Array.from(row, c => c ?? ''));
    if (rows.length > 50001) break;
  }
  return rows;
}

function readXlsx(buf) {
  try {
    const zip = unzip(buf), sheets = zip.names.filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!sheets.length) throw new Error(NOT_EXCEL);
    const shared = [...zip.read('xl/sharedstrings.xml').matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map(m => texts(m[1] ?? ''));
    let first;
    for (const s of sheets) { // the emails may be on the second or third sheet
      const rows = sheetRows(zip.read(s), shared);
      if (rows.some(r => r.some(c => /\S@\S+\.\S/.test(c)))) return rows;
      first ??= rows;
    }
    return first;
  } catch (e) {
    if (e.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('the workbook is too big. Split it into smaller files.');
    if (e.code) throw new Error('the file is damaged or not complete. Save it again and retry.');
    throw e;
  }
}

/** Rows for an Excel workbook, text for anything else. The content decides, not the file name. */
export function readFile(buf) {
  if (buf.subarray(0, 4).equals(Buffer.from('PK\x03\x04'))) return readXlsx(buf);
  if (buf.length > 3 && buf.readUInt32BE(0) === 0xD0CF11E0) throw new Error('it is an old Excel file or has a password. In Excel choose Save As, then Excel Workbook (.xlsx), without a password.');
  if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); } // Excel's plain "CSV" on Windows
}
