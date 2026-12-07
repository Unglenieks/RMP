// RMP (P7 R1, Sol 6 / Fable F2 / Opus 1): Flight and Rental car live on the Bookings tab and in Add booking like every
// other booking. The booking chooser hands the picked type to the transport form through this one-shot slot, so the
// form opens on Flight or Rental car without a new prop on either editor.
let pending: string | null = null

export function rmpSetTransportType(type: string | null): void {
  pending = type
}

/** The type the chooser picked, once; null when the form was opened some other way. */
export function rmpTakeTransportType(): string | null {
  const t = pending
  pending = null
  return t
}

/** The booking's own transport type for the Bookings list: a Flight or Rental car is listed there (P7 R1). */
export const rmpIsListedTransport = (type: string | null | undefined, shown: (t: string) => boolean): boolean => !!type && shown(type)
