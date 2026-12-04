import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { envelopeUnopened } from "@obsidion/front-core/headless"
import { buildAccountBatchCall, ensureContractRegisteredInPXE } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { errorCatalog } from "../src/errorCatalog"
import { actionFailed, failureCode } from "../src/failureCode"

describe("failureCode", () => {
  // The dangerous shapes: a tag may contain hyphens, and the verification errors carry a bare wire
  // name beside the account address with no @ anywhere. Both must reduce to a label.
  it("labels a hyphenated tag without echoing the tag", () => {
    const taken = new WalletError("name.registered", undefined, { data: { handle: "alice-bob" } })
    expect(failureCode(taken)).toBe("tag_taken")
  })

  it("degrades an unrecognised message to unknown rather than passing it through", () => {
    expect(failureCode(new Error("@alice-bob.zk.money exploded at 0xbeef"))).toBe("unknown")
  })

  it("counts a non-Error throw as unknown, whatever its text", () => {
    expect(failureCode("Contract not found on-chain at 0xbeef")).toBe("unknown")
  })

  it("labels a code by its catalog entry", () => {
    for (const code of Object.keys(errorCatalog) as ErrorCode[])
      expect(failureCode(new WalletError(code)), code).toBe(errorCatalog[code].report)
  })

  it.each([
    ["name.reserved", "tag_taken"],
    ["name.blocked", "tag_taken"],
    ["registration.fundingExpired", "reservation_lapsed"],
  ] as const)("names %s by its code", (code, label) => {
    expect(failureCode(new WalletError(code))).toBe(label)
  })

  it.each([
    "aborted",
    "passkey.gateCancelled",
    "account.creationCancelled",
    "wallet.promptOpen",
    "contact.notUpgraded",
    "account.sessionChanged",
    "account.noPasskeySession",
  ] as const)("counts nothing for %s, where the person stopped or chose", (code) => {
    expect(failureCode(new WalletError(code))).toBeNull()
  })

  it("counts a contract the node or the PXE lacks as contract_missing, wrapped or not", async () => {
    const address = AztecAddress.fromNumberUnsafe(0x11)
    const misses = await Promise.all(
      [
        ensureContractRegisteredInPXE(
          {} as never,
          { getContract: async () => undefined },
          address,
          () => Promise.reject(new Error("no artifact read")),
        ),
        buildAccountBatchCall(
          { pxe: { getContractInstance: async () => undefined } } as never,
          {} as never,
          address,
          [],
        ),
      ].map((miss) =>
        miss.then(
          () => undefined,
          (e: unknown) => e,
        ),
      ),
    )
    for (const miss of misses) {
      expect(failureCode(miss)).toBe("contract_missing")
      const wrapped = new WalletError("move.routeUnread", undefined, { cause: miss })
      expect(failureCode(wrapped)).toBe("contract_missing")
    }
  })

  it("counts a wrapped cause's own label as unknown, unless it is a contract miss", () => {
    const wrapped = new WalletError("move.routeUnread", undefined, {
      cause: new WalletError("account.locked"),
    })
    expect(errorCatalog["account.locked"].report).not.toBe("unknown")
    expect(failureCode(wrapped)).toBe("unknown")
  })

  it("counts the node's gas-limit refusal as unknown, not as a deposit below the minimum", () => {
    expect(failureCode(new Error("Gas limit is below the minimum fixed cost"))).toBe("unknown")
  })

  it.each([
    "wallet not ready",
    "the passkey returned no key material",
    "claim state lost",
    "not included within 60s",
    "the user operation reverted on-chain",
    "Registry resolves alice.zk.money to 0xbeef",
    "no r1 key was installed",
    "the reservation has expired",
    "below the registration minimum",
    "admission check unreachable",
  ])("counts text no wallet code throws any more as unknown: %s", (text) => {
    expect(failureCode(new Error(text))).toBe("unknown")
  })

  it("names a tag the Resolver holds no wallet for by its code", () => {
    const err = new WalletError("contact.unregistered", "@alice", { data: { tag: "alice" } })
    expect(failureCode(err)).toBe("user_not_registered")
  })

  it("names a locked wallet by its code", () => {
    expect(failureCode(new WalletError("account.locked", "no session keys"))).toBe("wallet_locked")
  })

  it("names a tag the passkey did not claim by its code", () => {
    const err = new WalletError("onboarding.tagMismatch", undefined, { data: { handle: "bob" } })
    expect(failureCode(err)).toBe("tag_mismatch")
  })

  it("maps a backup passkey whose envelope did not open by its code", () => {
    expect(failureCode(envelopeUnopened("decrypt"))).toBe("backup_envelope_failed")
  })

  it("gives a creation the browser mislabelled and left incomplete its own code", () => {
    // Its own bucket, so the Safari cohort is not folded into the provider refusals.
    const err = new WalletError("passkey.creationIncomplete", undefined, {
      data: { kind: "mislabelled" },
    })
    expect(failureCode(err)).toBe("passkey_incomplete_creation")
  })

  it("has no code for a browser that can't run passkeys, whichever way it says so", () => {
    // Android web views and iOS app browsers; their refusal card must not change these codes.
    const unsupported = new DOMException(
      "Error connecting to Web Authentication service",
      "NotSupportedError",
    )
    const closed = new DOMException(
      "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.",
      "NotAllowedError",
    )
    expect(failureCode(unsupported)).toBe("unknown")
    expect(failureCode(closed)).toBe("unknown")
  })
})

describe("actionFailed", () => {
  it("sends one action_failed under the error's label", () => {
    const send = vi.fn()
    actionFailed(send, "deposit:send", new WalletError("account.locked"))
    expect(send.mock.calls).toEqual([
      ["action_failed", { action: "deposit:send", code: "wallet_locked" }],
    ])
  })

  it("sends nothing when the person stopped", () => {
    const send = vi.fn()
    actionFailed(send, "deposit:send", new WalletError("aborted"))
    expect(send).not.toHaveBeenCalled()
  })
})
