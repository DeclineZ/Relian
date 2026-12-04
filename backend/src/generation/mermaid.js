/** Light validation/cleanup for LLM-written Mermaid flowcharts; invalid diagrams are dropped. */
export function cleanMermaid(dsl) {
  if (!dsl || typeof dsl !== 'string') return '';
  let text = dsl
    .replace(/```(?:mermaid)?/gi, '')
    .replace(/\[S\d+\]/g, '')
    .trim();
  if (!/^(graph|flowchart)\s+(LR|RL|TB|TD|BT)\b/.test(text)) return '';
  text = text.replace(/^flowchart\s+/, 'graph ');
  // Drop trailing lines until brackets and quotes balance (truncated output).
  const lines = text.split('\n');
  const balanced = (s) =>
    (s.match(/\[/g) ?? []).length === (s.match(/\]/g) ?? []).length &&
    (s.match(/"/g) ?? []).length % 2 === 0;
  while (lines.length > 1 && !balanced(lines.join('\n'))) lines.pop();
  const out = lines.join('\n');
  return balanced(out) && lines.length > 1 ? out : '';
}
