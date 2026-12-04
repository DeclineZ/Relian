#!/usr/bin/env node
/**
 * Index PDFs into a notebook from the command line (handy for evaluation or bulk loading).
 *   npm run ingest -- --notebook my-course notes1.pdf notes2.pdf
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ingestPdf } from '../src/ingest/index.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { notebook: { type: 'string', short: 'n' } },
});
if (!values.notebook || !positionals.length) {
  console.error('Usage: npm run ingest -- --notebook <id> <file.pdf> [...]');
  process.exit(1);
}

for (const file of positionals) {
  const buffer = fs.readFileSync(file);
  let last = '';
  const { document, duplicate } = await ingestPdf({
    notebookId: values.notebook,
    filename: path.basename(file),
    buffer,
    onProgress: (e) => {
      if (e.message && e.message !== last) {
        last = e.message;
        process.stdout.write(`\r  ${path.basename(file)}: ${e.message}`.padEnd(90));
      }
    },
  });
  console.log(`\r  ${document.filename}: ${duplicate ? 'already indexed' : `${document.pageCount} pages, ${document.chunkCount} chunks`} (${document.id})`.padEnd(90));
}
process.exit(0);
