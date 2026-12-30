export function orderNote(order?: { note?: string | null } | null): string {
  return order?.note ?? "";
}

// Omission preserves the latest stored note. An explicit empty string clears it.
export function salesNoteFields(note: string, original?: string) {
  return note === original ? {} : { note };
}
