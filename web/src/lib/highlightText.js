// Разбивает текст на куски для подсветки поиска.
// Возвращает обычные строки — вызывающий код рендерит их как текст, не как HTML.

export function highlightSegments(text, query) {
  const src = text == null ? '' : String(text);
  const needle = String(query || '');
  if (!src) return [];
  if (!needle) return [{ text: src, match: false }];

  const lower = src.toLowerCase();
  const q = needle.toLowerCase();
  const out = [];
  let i = 0;
  while (i < src.length) {
    const idx = lower.indexOf(q, i);
    if (idx === -1) {
      out.push({ text: src.slice(i), match: false });
      break;
    }
    if (idx > i) out.push({ text: src.slice(i, idx), match: false });
    out.push({ text: src.slice(idx, idx + q.length), match: true });
    i = idx + q.length;
  }
  return out;
}
