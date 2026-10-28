/**
 * The optional user-given name of a pot or group ("Ski trip"). Display-only: it rides the link
 * fragment and the XMTP messages, never the chain, so every reader treats it as untrusted text
 * from a peer.
 */

/** Cap on a name as measured on the wire. */
export const POT_NAME_MAX_BYTES = 48

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g

/**
 * Normalizes a peer-supplied name for display, or `undefined` when there is nothing usable left.
 * Never throws — a malformed name is dropped on its own, never taking its message with it.
 */
export function sanitizePotName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const name = value.replace(CONTROL_CHARS, " ").trim().replace(/\s+/g, " ")
  if (name.length === 0) return undefined
  return new TextEncoder().encode(name).length > POT_NAME_MAX_BYTES ? undefined : name
}
