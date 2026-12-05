// RMP: a checklist is typed or pasted in one go. "Every service: Wheel nuts; Brake fluid; Tire pressures"
// (items separated by ";" or new lines) becomes the list "Every service" with three tasks, in that order.
export function rmpSplitList(text: string): { name: string; items: string[] } {
  const raw = String(text || '').trim()
  const m = /^([^:;\n]{1,60}):\s*([\s\S]+)$/.exec(raw)
  if (!m) return { name: raw, items: [] }
  const items = m[2].split(/[;\n]+/).map(s => s.replace(/^\s*[-*•☐]\s*/, '').trim()).filter(Boolean).map(s => s.slice(0, 200))
  return items.length ? { name: m[1].trim(), items } : { name: raw, items: [] }
}
