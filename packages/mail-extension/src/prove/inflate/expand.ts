/**
 * Expand a token stream the way the circuit's output loop does: one token step per output byte.
 *
 * Written to mirror the circuit rather than to be fast, so a bug in that walk surfaces here in
 * milliseconds instead of in a proof.
 */

import type { InflateTrace, Token } from "./trace"

export function expandTokens(tokens: readonly Token[], length: number): Uint8Array {
  const out = new Uint8Array(length)
  let index = 0
  let done = 0
  for (let offset = 0; offset < length; offset++) {
    const token = tokens[index]
    if (!token) throw new RangeError(`token ${index} missing at output byte ${offset}`)
    if (token.distance === 0) {
      out[offset] = token.sym
    } else {
      if (token.distance > offset) throw new RangeError(`distance ${token.distance} at ${offset}`)
      out[offset] = out[offset - token.distance]!
    }
    done++
    if (done === token.run) {
      index++
      done = 0
    }
  }
  if (index !== tokens.length || done !== 0) throw new RangeError("tokens outlast the output")
  return out
}

/** Total output bytes the tokens claim, which is where the output loop stops. */
export function outputLength(tokens: readonly Token[]): number {
  let total = 0
  for (const token of tokens) total += token.run
  return total
}

export function expandTrace(trace: InflateTrace): Uint8Array {
  return expandTokens(trace.tokens, outputLength(trace.tokens))
}
