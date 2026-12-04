import type { SVGProps } from 'react'

/**
 * RMP: replaces TREK's square app icon (TREK's marks may not appear in a modified
 * version). Same props as upstream; draws the RMP icon file.
 */
export default function TrekIcon({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 512 512" aria-hidden className={className} {...props}>
      <image href="/icons/icon.svg" width="512" height="512" />
    </svg>
  )
}
