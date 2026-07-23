import { describe, expect, it } from "vitest"
// The adapter's INTERNALS are version-bound and may use Aztec types — that's
// the pattern the exit proved (reconstruct inside, DTOs across). These imports
// exist only inside the fake adapter implementation, never in the DTO layer.
import type { AztecAddress } from "@aztec/aztec.js/addresses"

/**
 * Can one full live send express end-to-end as GenerationStack DTOs with no
 * @aztec types crossing the boundary?
 *
 * Ground truth of the app's real send surface (useTokenAction.sendToken →
 * TokenService.sendToken):
 *   IN : `to` is already a plain string at the hook boundary (converted to
 *        AztecAddress inside); `amount`/`operationId` are strings; `isCancelled`
 *        a plain () => boolean; `resolveSpendMetadata` is account-derived
 *        (makeSpendMetadataResolver) — adapter-internal; fee options are built
 *        inside TokenService.
 *   OUT: the hook consumes exactly `txHandle.txHash.toString()`. Post-dispatch
 *        lifecycle is store-driven (pendingTxStore / TxLifecycleService).
 *
 * Compile-level proof: the DTO layer below imports nothing from @aztec/*, and a
 * version-bound adapter implements it over the real send shape — tsc passing
 * means the boundary holds.
 */

// ── DTO layer — ZERO @aztec imports ─────────────────────────────────
interface LiveSendRequest {
  /** Recipient L2 address, hex string. */
  recipient: string
  /** Human-readable amount (TokenService parses internally). */
  amount: string
  operationId?: string
}

interface LiveSendResult {
  /** Transaction hash, hex string — all the app boundary consumes. */
  txHash: string
}

interface LiveSendControl {
  /** Pre-dispatch cancel gate — plain callback, no Aztec types. */
  isCancelled?: () => boolean
}

interface LiveSendSurface {
  send(request: LiveSendRequest, control?: LiveSendControl): Promise<LiveSendResult>
}

// ── Version-bound adapter internals (structural facade of the REAL surface) ──
// Mirrors TokenService.sendToken's shape: (AztecAddress, string, options) →
// handle with txHash. The adapter owns the hex→AztecAddress conversion and
// the account-derived resolver, so neither crosses the DTO boundary.
type SpendResolverLike = (...args: never[]) => Promise<unknown>
interface SendTokenLike {
  sendToken(
    recipient: AztecAddress,
    amount: string,
    options?: {
      operationId?: string
      isCancelled?: () => boolean
      resolveSpendMetadata?: SpendResolverLike
    },
  ): Promise<{ txHash: { toString(): string } }>
}
interface AccountLike {
  makeSpendMetadataResolver(): Promise<SpendResolverLike>
}

function makeLiveSendAdapter(
  tokenService: SendTokenLike,
  account: AccountLike,
  parseAddress: (hex: string) => AztecAddress,
): LiveSendSurface {
  return {
    async send(request, control) {
      const resolveSpendMetadata = await account.makeSpendMetadataResolver()
      const handle = await tokenService.sendToken(parseAddress(request.recipient), request.amount, {
        ...(request.operationId !== undefined ? { operationId: request.operationId } : {}),
        ...(control?.isCancelled !== undefined ? { isCancelled: control.isCancelled } : {}),
        resolveSpendMetadata,
      })
      return { txHash: handle.txHash.toString() }
    },
  }
}

// ── Runtime smoke over the compile proof ─────────────────────────────
describe("live-send DTO boundary", () => {
  it("a full live send round-trips the DTO boundary — GO", async () => {
    const fakeService: SendTokenLike = {
      async sendToken(recipient, amount, options) {
        expect(String(recipient)).toBe("0xrecipient")
        expect(amount).toBe("1.5")
        expect(options?.operationId).toBe("op-1")
        expect(options?.resolveSpendMetadata).toBeTypeOf("function")
        return { txHash: { toString: () => "0xtxhash" } }
      },
    }
    const fakeAccount: AccountLike = {
      async makeSpendMetadataResolver() {
        return async () => ({})
      },
    }
    const adapter = makeLiveSendAdapter(
      fakeService,
      fakeAccount,
      (hex) => hex as unknown as AztecAddress, // version-bound conversion, adapter-internal
    )

    const result = await adapter.send(
      { recipient: "0xrecipient", amount: "1.5", operationId: "op-1" },
      { isCancelled: () => false },
    )
    expect(result).toEqual({ txHash: "0xtxhash" })
    // the DTO result is pure data — JSON round-trip identical
    expect(JSON.parse(JSON.stringify(result))).toEqual(result)
  })
})
