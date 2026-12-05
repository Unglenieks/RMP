// RMP: a rally checklist such as "Every service" is worked through at Service 1, 2 and 3. TREK's to-dos are
// one-shot, so the list was done after the first service (field test 2, F6). "Untick all" resets one list.
import { RotateCcw } from 'lucide-react'

export function RmpUntickAll({ done, onUntick }: { done: { id: number }[]; onUntick: (ids: number[]) => unknown }) {
  if (!done.length) return null
  return (
    <button type="button" onClick={() => onUntick(done.map(d => d.id))} title="Untick every item in this list, for the next service"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 99, background: 'var(--bg-card)',
        border: 0, color: 'var(--text-primary)', fontSize: 'calc(11.5px * var(--fs-scale-caption, 1))', fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}>
      <RotateCcw size={12} /> Untick all ({done.length})
    </button>
  )
}
