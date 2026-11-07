/**
 * Bounded waits for DOM animation ends: an end event may never fire (a skipped or interrupted
 * animation), so a timer stands in for it. Each returns what cancels the wait.
 */

/** Runs `then` once, on the first `type` event of `target` that `matches`, or after `ms`. */
export function untilEvent<E extends Event = Event>(
  target: EventTarget,
  type: string,
  matches: (e: E) => boolean,
  ms: number,
  then: () => void,
): () => void {
  const on = (e: Event) => {
    if (matches(e as E)) go()
  }
  const go = () => {
    cancel()
    then()
  }
  const timer = setTimeout(go, ms)
  target.addEventListener(type, on)
  const cancel = () => {
    clearTimeout(timer)
    target.removeEventListener(type, on)
  }
  return cancel
}

/** Runs `then` after `ms`. */
export function delay(ms: number, then: () => void): () => void {
  const timer = setTimeout(then, ms)
  return () => clearTimeout(timer)
}
