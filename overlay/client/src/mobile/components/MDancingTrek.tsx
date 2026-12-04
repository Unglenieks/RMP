/**
 * RMP: replaces TREK's mascot, which is drawn from the TREK mark (TREK's marks may not
 * appear in a modified version). Same exports and props as upstream so every empty
 * state keeps working; it shows the RMP icon, quietly.
 */
export type TrekScene =
  | 'idle' | 'chat' | 'transport' | 'bookings' | 'guide' | 'packing' | 'files' | 'notes' | 'links'
  | 'polls' | 'journey' | 'collections' | 'dashboard' | 'atlas' | 'notifications' | 'costs'
  | 'search' | 'tasks' | 'tours'

export type TrekMood = 'default' | 'happy' | 'sad' | 'sleepy' | 'confused' | 'error'

type MascotProps = {
  size?: number
  scene?: TrekScene
  mood?: TrekMood
  className?: string
}

export default function MDancingTrek({ size = 96, mood, className = '' }: MascotProps) {
  return (
    <img
      src="/icons/icon.svg"
      alt=""
      aria-hidden
      width={size}
      height={size}
      className={className}
      style={{ width: size, height: size, opacity: mood === 'error' || mood === 'sad' ? 0.55 : 0.9, borderRadius: size * 0.19 }}
    />
  )
}
