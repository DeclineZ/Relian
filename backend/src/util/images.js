import { config } from '../config.js';

/**
 * Optional illustration lookup for flashcards that ask for one.
 *   wikimedia (default) - Wikimedia Commons search, no API key, freely licensed images
 *   google              - Google Programmable Search (GOOGLE_API_KEY + GOOGLE_CX)
 *   off
 */
const USER_AGENT = 'ReLian/2.0 (open-source study app)';

async function wikimedia(keyword) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrsearch: `filetype:bitmap ${keyword}`,
    gsrnamespace: '6',
    gsrlimit: '1',
    prop: 'imageinfo',
    iiprop: 'url',
    iiurlwidth: '640',
  });
  const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return null;
  const pages = Object.values((await res.json()).query?.pages ?? {});
  return pages[0]?.imageinfo?.[0]?.thumburl ?? pages[0]?.imageinfo?.[0]?.url ?? null;
}

async function google(keyword) {
  const { googleKey, googleCx } = config.images;
  if (!googleKey || !googleCx) return null;
  const params = new URLSearchParams({
    key: googleKey, cx: googleCx, q: keyword, searchType: 'image', num: '1', safe: 'high', imgType: 'photo', imgSize: 'medium',
  });
  const res = await fetch(`https://www.googleapis.com/customsearch/v1?${params}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  return (await res.json()).items?.[0]?.link ?? null;
}

export async function findImage(keyword) {
  const kw = keyword?.trim();
  if (!kw || config.images.provider === 'off') return null;
  try {
    return config.images.provider === 'google' ? await google(kw) : await wikimedia(kw);
  } catch (err) {
    console.warn(`[images] lookup failed for "${kw}": ${err.message}`);
    return null;
  }
}
