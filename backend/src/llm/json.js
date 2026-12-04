/**
 * Lenient JSON extraction for model output: strips code fences and reasoning tags, then
 * falls back to the outermost balanced {...} or [...] block. Returns undefined on failure.
 */
export function parseJsonLoose(text) {
  if (text == null) return undefined;
  const cleaned = String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through
  }
  // Try the shape that opens first, so an array of objects is not mistaken for its first element.
  const shapes = [['{', '}'], ['[', ']']]
    .filter(([open]) => cleaned.includes(open))
    .sort((a, b) => cleaned.indexOf(a[0]) - cleaned.indexOf(b[0]));
  for (const [open, close] of shapes) {
    const block = balancedBlock(cleaned, open, close);
    if (block) {
      try {
        return JSON.parse(block);
      } catch {
        // try the next shape
      }
    }
  }
  return undefined;
}

function balancedBlock(text, open, close) {
  // Take the largest top-level block: models sometimes echo a small example before the answer.
  let best = null;
  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        const block = text.slice(start, i + 1);
        if (!best || block.length > best.length) best = block;
        start = i;
        break;
      }
    }
  }
  return best;
}
