import { describe, expect, it } from "vitest"
import {
  normalizePaylinkFailure,
  presentationFor,
  PAYLINK_PRESENTATION,
  type PaylinkFlow,
} from "../src/features/paylink/paylinkErrors"

/** Aztec wraps a failed Noir assert like this before it reaches a catch block. */
const simulated = (assertText: string, source = "assert(cond)") =>
  new Error(`Assertion failed: ${assertText} '${source}'`)

describe("normalizePaylinkFailure", () => {
  it("maps a Noir assert reached through Aztec's SimulationError wrapper", () => {
    const f = normalizePaylinkFailure(simulated("daily allowance exhausted"), "claim")
    expect(f).toMatchObject({ kind: "expected", code: "sponsor_daily_limit" })
    expect(presentationFor(f).copy).toMatch(/today's free transactions/)
  })

  // The one message that means opposite things either side of the claim window. Without the flow
  // there is nothing in the string to tell them apart.
  it("reads the same timestamp assert differently per flow", () => {
    const err = simulated("Timestamp mismatch.")
    expect(normalizePaylinkFailure(err, "claim").code).toBe("link_expired")
    expect(normalizePaylinkFailure(err, "reclaim").code).toBe("reclaim_too_early")
  })

  it("does not read a create-time nullifier collision as an already-spent link", () => {
    const err = new Error("Invalid tx: Existing nullifier")
    expect(normalizePaylinkFailure(err, "claim").code).toBe("link_already_spent")
    expect(normalizePaylinkFailure(err, "create").kind).toBe("unexpected")
  })

  it("treats a cancelled Google sign-in as cancelled, not a failure", () => {
    const f = normalizePaylinkFailure(new Error("Google sign-in was cancelled"), "claim")
    expect(f.kind).toBe("cancelled")
  })

  it("recognises the wallet's AbortError by name", () => {
    const abort = new Error("AbortError")
    abort.name = "AbortError"
    expect(normalizePaylinkFailure(abort, "claim")).toMatchObject({
      kind: "cancelled",
      code: "user_cancelled",
    })
  })

  it("walks the cause chain so a wrapped error still classifies", () => {
    const wrapped = new Error("claim dispatch failed", {
      cause: simulated("daily allowance exhausted"),
    })
    expect(normalizePaylinkFailure(wrapped, "claim").code).toBe("sponsor_daily_limit")
  })

  it("accepts non-Error throws", () => {
    expect(normalizePaylinkFailure("Invalid paylink link", "claim").code).toBe("link_malformed")
  })

  // Ordering regression guards: a reordering would silently relabel these.
  it("prefers the specific rule over the catch-all buckets", () => {
    expect(normalizePaylinkFailure(new Error("Failed to fetch registry: 503"), "claim").code).toBe(
      "registry_unreachable",
    )
    expect(normalizePaylinkFailure(new Error("TypeError: Failed to fetch"), "claim").code).toBe(
      "network",
    )
    // A stale-deploy chunk 404 needs a reload, not a retry — must not fall into `network`.
    expect(
      normalizePaylinkFailure(
        new Error("Failed to fetch dynamically imported module: /assets/zkJWT-abc123.js"),
        "claim",
      ).code,
    ).toBe("chunk_load_failed")
  })
})

describe("presentationFor", () => {
  it("never shows a raw unknown message as primary copy", () => {
    const leaky = new Error("claim failed for bob@example.com at 0xdeadbeef")
    const f = normalizePaylinkFailure(leaky, "claim")
    expect(f).toMatchObject({ kind: "unexpected", code: "unknown" })
    const p = presentationFor(f)
    expect(p.copy).not.toContain("bob@example.com")
    expect(p.copy).toMatch(/Something unexpected went wrong/)
    expect(p.report).toBe(true)
  })

  it("gives every mapped code non-empty copy", () => {
    for (const [code, presentation] of Object.entries(PAYLINK_PRESENTATION)) {
      expect(presentation.copy.length, code).toBeGreaterThan(0)
    }
  })

  it("maps end to end for a spread of real messages", () => {
    const cases: [string, PaylinkFlow, string][] = [
      ["Invalid paylink link", "claim", "link_malformed"],
      ["No active subscription for this user", "claim", "sponsor_not_subscribed"],
      ["Assertion failed: invalid jwk 'x'", "claim", "jwk_rotated"],
      ["Assertion failed: stale zkJWT proof 'x'", "claim", "proof_stale"],
      ["the Google sign-in popup was blocked — allow popups and try again", "claim", "popup_blocked"],
      ["Assertion failed: not the sender of the note 'x'", "reclaim", "reclaim_not_sender"],
      ["no free paylink nonce for day 20310", "create", "create_daily_cap"],
      ["no passkey on this device — enter with your passkey first", "signin", "passkey_missing"],
      ["submit failed after 3 attempts against the fleet at https://x (last: 502)", "claim", "enclave_unreachable"],
      ["TEE 0xabc PCR0 not approved in portal", "claim", "tee_attestation"],
      ["Tx 0x123 submitted but pending-record persist failed: quota", "claim", "tx_no_receipt"],
      ["QuotaExceededError: exceeded the quota", "create", "storage_full"],
    ]
    for (const [message, flow, code] of cases) {
      const f = normalizePaylinkFailure(new Error(message), flow)
      expect(f.code, message).toBe(code)
      expect(presentationFor(f).copy.length, message).toBeGreaterThan(0)
    }
  })
})
