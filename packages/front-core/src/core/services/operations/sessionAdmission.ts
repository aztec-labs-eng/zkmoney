// One counter for the session: every proving or sending path admits itself synchronously before its
// first await and releases once its result is persisted. A refused session admits nothing new, and the
// shutdown waits until nothing admitted is live. The hard stop on sends is the guarded node client;
// this counter is how the shutdown knows when to run.

export class SessionRefusedError extends Error {
  constructor() {
    super("The session was refused: the node no longer matches L1")
    this.name = "SessionRefusedError"
    Object.setPrototypeOf(this, SessionRefusedError.prototype)
  }
}

type AdmittedListener = (hasAdmitted: boolean) => void

let refused = false
let admitted = 0
const listeners = new Set<AdmittedListener>()

function notify() {
  const live = admitted > 0
  for (const listener of listeners) {
    try {
      listener(live)
    } catch (err) {
      console.warn("[sessionAdmission] listener threw:", err)
    }
  }
}

/** Throws `SessionRefusedError` once refused; otherwise counts one admission until `release` is called. */
export function admit(): () => void {
  if (refused) throw new SessionRefusedError()
  admitted++
  let released = false
  return () => {
    if (released) return
    released = true
    admitted--
    if (admitted === 0) notify()
  }
}

/**
 * Run `run` under one admission, taken synchronously before it starts and released once it settles.
 * A refused session runs nothing: `onRefused` answers instead, or the call rejects with the refusal.
 */
export function withAdmission<T>(
  run: () => Promise<T> | T,
  onRefused?: (err: SessionRefusedError) => Promise<T> | T,
): Promise<T> {
  let release: () => void
  try {
    release = admit()
  } catch (err) {
    if (!onRefused) return Promise.reject(err)
    return new Promise<T>((resolve) => resolve(onRefused(err as SessionRefusedError)))
  }
  let result: Promise<T>
  try {
    result = Promise.resolve(run())
  } catch (err) {
    release()
    return Promise.reject(err)
  }
  return result.finally(release)
}

export function refuse(): void {
  refused = true
}

export const isRefused = () => refused
export const hasAdmitted = () => admitted > 0

/** Fires with `false` when the last admission is released. */
export function subscribeAdmitted(listener: AdmittedListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Resolves once nothing admitted is live. */
export function whenNothingAdmitted(): Promise<void> {
  if (!hasAdmitted()) return Promise.resolve()
  return new Promise((resolve) => {
    const unsubscribe = subscribeAdmitted((live) => {
      if (live) return
      unsubscribe()
      resolve()
    })
  })
}

/** Test seam: back to a fresh session. */
export function resetSessionAdmission(): void {
  refused = false
  admitted = 0
  listeners.clear()
}
