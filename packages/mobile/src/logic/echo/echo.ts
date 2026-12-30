/** A text a field sent to the engine, which has not finished echoing back yet. */
export interface Sent {
  text: string
  replied?: boolean
}

/** The local text, the last text read from the engine, and the edits still in flight. */
export interface EchoState {
  typed: string
  seen: string
  sent: readonly Sent[]
}

export const echoState = (value: string): EchoState => ({ typed: value, seen: value, sent: [] })

/**
 * What a field does with `value`, the engine's copy of its text, given what it sent and has not
 * seen back yet. An echo of its own typing is dropped, so a slow echo never undoes a later key. Any
 * other value, such as Fill in's, replaces the text.
 */
export function afterEcho(
  sent: readonly Sent[],
  value: string,
): { sent: readonly Sent[]; adopt: boolean } {
  const at = sent.findIndex(({ text }) => text === value)
  if (at < 0) return { sent: [], adopt: true }
  const left = sent.slice(at + 1)
  return { sent: allSettledAt(left, value) ? [] : left, adopt: false }
}

/** Whether every sent edit has been replied to and the final one already matches `seen`. */
const allSettledAt = (sent: readonly Sent[], seen: string) =>
  sent.length > 0 && sent.every((item) => item.replied) && sent[sent.length - 1]!.text === seen

/** Pure transition when the user types `text` (which sends `sentText` to the engine). */
export function typeEcho(state: EchoState, text: string, one: Sent): EchoState {
  return { typed: text, seen: state.seen, sent: [...state.sent, one] }
}

/** Pure transition when the engine's `value` prop changes. Idempotent across repeated renders. */
export function syncEcho(state: EchoState, value: string): EchoState {
  if (value === state.seen) return state
  const next = afterEcho(state.sent, value)
  return next.adopt
    ? { typed: value, seen: value, sent: [] }
    : { typed: state.typed, seen: value, sent: next.sent }
}

/**
 * Pure transition once `send(one.text)` settles.
 *
 * A successful reply marks `one` replied rather than dropping it while later edits are still in
 * flight, so a reply that beats an async `onStores` render cannot cause the delayed echo to clobber
 * newer typing. Once every sent edit has replied and the final one matches `seen` (e.g., typed and
 * cleared before any echo), the queue clears so a later Fill in with the same text is adopted.
 * A failed reply (`ok === false`) drops `one` and resyncs `typed` to `seen` when no newer edit sits
 * behind it.
 */
export function replyEcho(state: EchoState, one: Sent, ok = true): EchoState {
  const at = state.sent.indexOf(one)
  if (at < 0) return state
  if (!ok) {
    const left = state.sent.slice(at + 1)
    return left.length === 0
      ? { typed: state.seen, seen: state.seen, sent: [] }
      : { ...state, sent: left }
  }
  const next = state.sent.map((item, i) => (i === at ? { ...item, replied: true } : item))
  return { ...state, sent: allSettledAt(next, state.seen) ? [] : next }
}
