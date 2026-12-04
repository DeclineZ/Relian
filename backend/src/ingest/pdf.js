import { extractText, getDocumentProxy, getMeta } from 'unpdf';
import { normalizeText, stripRepeatedLines } from './text.js';
import { repairThaiExtraction } from './thai.js';

/**
 * Extract per-page text (page numbers are what citations point at), then clean it:
 * Thai glyph repair, Unicode fixes, de-hyphenation, and removal of running headers/footers.
 */
export async function extractPdf(buffer) {
  const data = buffer instanceof Uint8Array ? new Uint8Array(buffer) : new Uint8Array(buffer.buffer ?? buffer);
  let pdf;
  try {
    pdf = await getDocumentProxy(data);
  } catch (err) {
    throw Object.assign(new Error(`Could not read PDF: ${err.message}`), { status: 400 });
  }
  const [{ text }, meta] = await Promise.all([
    extractText(pdf, { mergePages: false }),
    getMeta(pdf).catch(() => ({ info: {} })),
  ]);
  const repaired = await Promise.all(text.map(repairThaiExtraction));
  const pages = stripRepeatedLines(repaired.map(normalizeText));
  const title = typeof meta?.info?.Title === 'string' && meta.info.Title.trim().length > 2 ? meta.info.Title.trim() : null;
  await pdf.destroy?.();
  return { pages, title, pageCount: pages.length };
}
