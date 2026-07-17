/**
 * Module-level emitter for the global error/info modal, callable from any
 * catch block without a React context. `ErrorModalHost` (mounted once at the
 * root) subscribes and renders `NativeErrorModalView`.
 */
export type ErrorModalPayload = {
  title: string
  message: string
  /** Raw technical payload, rendered smaller under the message. */
  detail?: string
  /** "info" hides the Report button. */
  kind?: "error" | "info"
  /** Flow tag included in shared error reports, e.g. "deposit:send". */
  context?: string
}

let listener: ((payload: ErrorModalPayload | null) => void) | null = null
// Buffers errors raised before `ErrorModalHost` mounts (early boot); flushed
// on subscribe so they are not silently dropped.
let pending: ErrorModalPayload[] = []
const MAX_PENDING = 3

export function showErrorModal(payload: ErrorModalPayload): void {
  if (listener) listener(payload)
  else if (pending.length < MAX_PENDING) pending.push(payload)
}

export function dismissErrorModal(): void {
  listener?.(null)
}

export function subscribeErrorModal(l: (payload: ErrorModalPayload | null) => void): () => void {
  listener = l
  for (const p of pending.splice(0)) l(p)
  return () => {
    if (listener === l) listener = null
  }
}
