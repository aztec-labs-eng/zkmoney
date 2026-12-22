/** A text a field sent to the engine, which has not acknowledged it yet. */
export interface Sent {
  text: string
}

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
  return at < 0 ? { sent: [], adopt: true } : { sent: sent.slice(at + 1), adopt: false }
}

/**
 * What is still to come back once the engine replied to `one`. Its echo reaches the app before the
 * reply, or never when the engine's text did not change, so a later value is not that echo.
 */
export const afterReply = (sent: readonly Sent[], one: Sent): readonly Sent[] =>
  sent.slice(sent.indexOf(one) + 1)
