/**
 * X-session credential helpers for tests that need to drive a REAL credential gate rather than
 * a pass-through: an in-memory session store with a genuine monotonic CAS, and the request
 * headers a browser client would produce. The signature is over the caller's own clientDataHash,
 * so each route can bind its own preimage.
 */

import { generateKeyPairSync, sign as signWithKey } from "node:crypto"
import { vi } from "vitest"

import {
  SESSION_COUNTER_HEADER,
  SESSION_HEADER,
  SESSION_SIGNATURE_HEADER,
} from "../../src/gating/xSessionCredential.js"

export const SESSION_ID = "sess-1"

export type SessionKeyPair = ReturnType<typeof generateKeyPairSync<"ec">>

/** A P-256 pair plus its JWK, the shape the session store holds. */
export function generateSessionKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  return { privateKey, publicKey, jwk: publicKey.export({ format: "jwk" }) as JsonWebKey }
}

/** An X session store stubbed to one in-memory session, with a real monotonic CAS. Omitting
 * `boundName` yields a session that vouches for no name, so /domain/sign skips the binding. */
export function fakeSessionStore(subject: string, publicKey: JsonWebKey, boundName?: Buffer) {
  let counter = 0
  return {
    store: {
      getSession: vi.fn(async (id: string) =>
        id === SESSION_ID
          ? { subject, boundName, publicKey, counter, expiresAt: Date.now() + 60_000 }
          : undefined,
      ),
      advanceCounter: vi.fn(async (id: string, next: number) => {
        if (id !== SESSION_ID || next <= counter) return false
        counter = next
        return true
      }),
    },
    get counter() {
      return counter
    },
  }
}

/** The three headers a session-credentialed request carries, signed over `clientDataHash`. */
export function xSessionHeaders(
  privateKey: SessionKeyPair["privateKey"],
  counter: number,
  clientDataHash: Buffer,
): Record<string, string> {
  const counterBytes = Buffer.alloc(4)
  counterBytes.writeUInt32BE(counter)
  const signature = signWithKey("sha256", Buffer.concat([clientDataHash, counterBytes]), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  })
  return {
    [SESSION_HEADER]: SESSION_ID,
    [SESSION_SIGNATURE_HEADER]: signature.toString("base64url"),
    [SESSION_COUNTER_HEADER]: String(counter),
  }
}
