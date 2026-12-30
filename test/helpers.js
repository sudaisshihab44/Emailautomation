import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export const dir = process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maildesk-'));
export const csv = n => 'Email,First Name,Company\n' + Array.from({ length: n }, (_, i) => `person${i}@example.com,Name${i},"Shop ${i}, Ltd"`).join('\n');
