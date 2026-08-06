import { describe, it, expect, vi } from "vitest"
import type { ObsidionWallet, TokenService } from "@obsidion/sdk"

import { createTokenTransferVerifier } from "../../src/xmtp/transferVerifier"
import type { TransferEventClaimsEnvelope } from "../../src/xmtp/receiverTypes"

const SENDER = "0x" + "11".repeat(32)
const RECIPIENT = "0x" + "22".repeat(32)
const TX_HASH = "0x" + "03".repeat(32)

const claims: TransferEventClaimsEnvelope = {
  sender: SENDER,
  recipient: RECIPIENT,
  amount: "1000",
  blockNumber: 7,
  txHash: TX_HASH,
  useRawAmount: true,
}

/** Decoded on-chain event as the sdk verifier returns it (runtime types stringify). */
function decodedEvent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    from: { toString: () => SENDER },
    to: { toString: () => RECIPIENT },
    amount: 1000n,
    blockNumber: 7,
    ...overrides,
  }
}

function fakeTokenService(
  verifyTransferClaims: (claims: unknown) => Promise<unknown>,
): TokenService {
  return { verifyTransferClaims } as unknown as TokenService
}

function fakeWallet(pxe: Record<string, unknown>): ObsidionWallet {
  return { pxe } as unknown as ObsidionWallet
}

describe("createTokenTransferVerifier", () => {
  it("maps a verified claim to the decoded on-chain event values", async () => {
    const verify = vi.fn(async () => ({ ok: true, event: decodedEvent() }))
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(verify),
      wallet: fakeWallet({ registerTaggingSecretSource: async () => {} }),
    })

    const result = await verifier.verify(claims)

    expect(result).toEqual({
      ok: true,
      event: { from: SENDER, to: RECIPIENT, amount: "1000", txHash: TX_HASH, blockNumber: 7 },
    })
    // The sdk verifier received parsed runtime claims with useRawAmount mandated.
    const sdkClaims = verify.mock.calls[0][0] as any
    expect(sdkClaims.amount).toBe(1000n)
    expect(sdkClaims.useRawAmount).toBe(true)
    expect(sdkClaims.sender.toString()).toBe(SENDER)
    expect(sdkClaims.recipient.toString()).toBe(RECIPIENT)
  })

  it("maps a mismatch to the rejected outcome", async () => {
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => ({ ok: false, reason: "mismatch" })),
      wallet: fakeWallet({ registerTaggingSecretSource: async () => {} }),
    })

    expect(await verifier.verify(claims)).toEqual({ ok: false, reason: "rejected" })
  })

  it("maps a non-mismatch verifier failure to threw with its cause", async () => {
    const cause = new Error("pxe not synced")
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => ({
        ok: false,
        reason: "not-yet-available",
        cause,
      })),
      wallet: fakeWallet({ registerTaggingSecretSource: async () => {} }),
    })

    expect(await verifier.verify(claims)).toEqual({ ok: false, reason: "threw", cause })
  })

  it("maps a verifier throw to threw", async () => {
    const cause = new Error("boom")
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => {
        throw cause
      }),
      wallet: fakeWallet({ registerTaggingSecretSource: async () => {} }),
    })

    expect(await verifier.verify(claims)).toEqual({ ok: false, reason: "threw", cause })
  })

  it("maps malformed claims to threw without calling the verifier", async () => {
    const verify = vi.fn(async () => ({ ok: true, event: decodedEvent() }))
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(verify),
      wallet: fakeWallet({ registerTaggingSecretSource: async () => {} }),
    })

    const result = await verifier.verify({ ...claims, amount: "not-a-bigint" })

    expect(result).toMatchObject({ ok: false, reason: "threw" })
    expect((result as { cause?: unknown }).cause).toBeInstanceOf(SyntaxError)
    expect(verify).not.toHaveBeenCalled()
  })

  it("registers the sender via registerTaggingSecretSource when present", async () => {
    const registerTaggingSecretSource = vi.fn(async () => {})
    const registerSender = vi.fn(async () => {})
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => ({ ok: true, event: decodedEvent() })),
      wallet: fakeWallet({ registerTaggingSecretSource, registerSender }),
    })

    await verifier.verify(claims)

    expect(registerTaggingSecretSource).toHaveBeenCalledTimes(1)
    const arg = registerTaggingSecretSource.mock.calls[0][0] as any
    expect(arg.kind).toBe("address-derived")
    expect(arg.sender.toString()).toBe(SENDER)
    expect(registerSender).not.toHaveBeenCalled()
  })

  it("falls back to registerSender when registerTaggingSecretSource is absent", async () => {
    const registerSender = vi.fn(async () => {})
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => ({ ok: true, event: decodedEvent() })),
      wallet: fakeWallet({ registerSender }),
    })

    await verifier.verify(claims)

    expect(registerSender).toHaveBeenCalledTimes(1)
    expect((registerSender.mock.calls[0][0] as any).toString()).toBe(SENDER)
  })

  it("warns but still verifies when sender registration throws", async () => {
    const registrationError = new Error("pxe registration down")
    const onRegistrationWarn = vi.fn()
    const verifier = createTokenTransferVerifier({
      tokenService: fakeTokenService(async () => ({ ok: true, event: decodedEvent() })),
      wallet: fakeWallet({
        registerTaggingSecretSource: async () => {
          throw registrationError
        },
      }),
      onRegistrationWarn,
    })

    const result = await verifier.verify(claims)

    expect(result.ok).toBe(true)
    expect(onRegistrationWarn).toHaveBeenCalledWith(registrationError)
  })
})
