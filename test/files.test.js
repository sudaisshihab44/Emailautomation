import './helpers.js';
import test from 'node:test'; import assert from 'node:assert/strict'; import zlib from 'node:zlib';
const { parseContacts } = await import('../src/contacts.js');
// A small .xlsx: a zip with the sheets and the shared texts.
function zip(files) {
  const parts = [], dir = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = zlib.deflateRawSync(text), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(text.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, d); dir.push(c, n); at += 30 + n.length + d.length;
  }
  const e = Buffer.alloc(22), d = Buffer.concat(dir); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}
const s = (ref, i) => `<c r="${ref}" t="s"><v>${i}</v></c>`, sheet = rows => `<worksheet><sheetData>${rows}</sheetData></worksheet>`;
const emails = x => parseContacts(x).map(c => c.email);

test('Excel workbooks: names, gaps, rich text, symbols, and a later sheet', () => {
  const book = zip({ 'xl/sharedStrings.xml': '<sst><si><t>Full Name</t></si><si><t>Email</t></si><si><t xml:space="preserve">Ann </t></si><si><r><t>BOB@</t></r><r><t>x.com</t></r></si><si><t>A &amp; B</t></si><si><t>Company</t></si></sst>',
    'xl/worksheets/sheet1.xml': sheet('<row r="1"/><row r="2"><c r="A2"/></row>'),
    'xl/worksheets/sheet2.xml': sheet(`<row r="1">${s('A1', 0)}${s('C1', 1)}${s('D1', 5)}</row><row r="2">${s('A2', 2)}<c r="B2" s="1"/><c r="C2" t="inlineStr"><is><t>ann@x.com</t></is></c>${s('D2', 4)}</row><row r="3">${s('C3', 3)}</row>`) });
  const r = parseContacts(book);
  assert.deepEqual(r.map(c => [c.email, c.name, c.company]), [['ann@x.com', 'Ann', 'A & B'], ['bob@x.com', '', '']]);
});
test('a sheet with only emails and no header', () => {
  assert.deepEqual(emails(zip({ 'xl/worksheets/sheet1.xml': sheet('<row><c t="str"><v>a@x.com</v></c></row><row><c t="str"><v>b@x.com</v></c></row>') })), ['a@x.com', 'b@x.com']);
});
test('bad workbooks give a clear message', () => {
  const ok = zip({ 'xl/worksheets/sheet1.xml': sheet('') });
  assert.throws(() => parseContacts(ok.subarray(0, 40)), /damaged/);
  assert.throws(() => parseContacts(zip({ 'word/document.xml': 'x' })), /not an Excel workbook/);
  assert.throws(() => parseContacts(Buffer.from('D0CF11E0A1B11AE1', 'hex')), /old Excel file/);
  assert.throws(() => parseContacts(zip({ 'xl/worksheets/sheet1.xml': Buffer.alloc(61e6, 32) })), /too big/);
  assert.throws(() => parseContacts(zip({ 'xl/worksheets/sheet1.xml': sheet('<row><c r="XFD1" t="str"><v>a@x.com</v></c></row>') })), /100 columns/);
  assert.deepEqual(emails(Buffer.alloc(0)), []);
});
test('every kind of CSV that Excel saves', () => {
  const t = 'Email;Name\r\njo@x.com;José\r\n', want = [['jo@x.com', 'José']], got = b => parseContacts(b).map(c => [c.email, c.name]);
  assert.deepEqual(got(Buffer.from(t)), want);
  assert.deepEqual(got(Buffer.from('\uFEFF' + t)), want);
  assert.deepEqual(got(Buffer.from(t, 'latin1')), want);
  assert.deepEqual(got(Buffer.from('\uFEFF' + t.replaceAll(';', '\t'), 'utf16le')), want);
  assert.deepEqual(got(Buffer.from('sep=;\r\n' + t)), want);
  assert.deepEqual(got(Buffer.from(t.replaceAll('\r\n', '\r'))), want);
});
test('a "Mailing address" column is not taken for the emails', () => {
  assert.deepEqual(emails('Name,Mailing address,Contact\nAnn,1 Main St,ann@x.com'), ['ann@x.com']);
});
