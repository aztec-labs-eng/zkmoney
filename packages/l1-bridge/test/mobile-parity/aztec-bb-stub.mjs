/**
 * Minimal `@aztec/bb.js` stub for the mobile-fork parity test.
 *
 * The mobile `@aztec/foundation` fork's `Fr` (curves/bn254/field.js) and
 * `crypto/random` import `BarretenbergNative` / `randomBytes` from `@aztec/bb.js`
 * at the top level. On a real device that resolves to the JSI/native bb-rn fork,
 * which transitively drags react-native and cannot load in plain Node.
 *
 * Crucially, `BarretenbergNative` is referenced ONLY inside `Fr.sqrt()` /
 * `Fq.sqrt()` (call-time, never at module load), and `sqrt` is NOT on the stealth
 * derivation path. `randomBytes` is only used for the random-ephemeral fallback,
 * which the deterministic derive path never hits. So stubbing these two exports
 * lets the fork's pure-JS field arithmetic + `sha256ToField` (hash.js) load and
 * run in Node — exercising the exact code the device runs for our derivation,
 * minus the one native op we provably never call.
 *
 * The functions throw if ever invoked, so any accidental reliance on native bb
 * inside the parity test fails loudly rather than silently passing.
 */

export class BarretenbergNative {
  static async initSingleton() {
    throw new Error(
      "[mobile-parity] BarretenbergNative.initSingleton() called — native bb is " +
        "not available in the Node parity harness and must not be on the derive path",
    )
  }
}

export function randomBytes() {
  throw new Error(
    "[mobile-parity] randomBytes() called — the deterministic derive path must " +
      "never use the random-ephemeral fallback",
  )
}
