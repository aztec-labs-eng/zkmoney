/**
 * Shared `ITokenTransferVerifier` over `TokenService.verifyTransferClaims`: parses the primitive
 * claims envelope into sdk runtime types, registers the sender with PXE (else the on-chain
 * TransferEvent never decrypts into the recipient's scope), and returns the decoded on-chain event
 * values — never the wire claims — so downstream cross-checks compare against on-chain data.
 * `useRawAmount: true` is mandated: the wire amount is the raw bigint string, and scaling it through
 * `parseAmount` could store an amount that does not match what was cryptographically proven.
 * Platform adapters (mobile `TokenServiceVerifierAdapter`, web `createTransferVerifier`) delegate
 * here.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import type { ObsidionWallet, TokenService, TokenTransferEventClaims } from "@obsidion/sdk"
import type {
  ITokenTransferVerifier,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "./receiverTypes.js"

export interface TokenTransferVerifierDeps {
  tokenService: TokenService
  wallet: ObsidionWallet
  /** Called when pre-verify PXE sender registration fails; verify still runs. */
  onRegistrationWarn?: (cause: unknown) => void
}

export function createTokenTransferVerifier(
  deps: TokenTransferVerifierDeps,
): ITokenTransferVerifier {
  return {
    async verify(
      claims: TransferEventClaimsEnvelope,
    ): Promise<
      | { ok: true; event: VerifiedTransferEvent }
      | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
    > {
      let sdkClaims: TokenTransferEventClaims
      try {
        sdkClaims = {
          sender: AztecAddress.fromStringUnsafe(claims.sender),
          recipient: AztecAddress.fromStringUnsafe(claims.recipient),
          amount: BigInt(claims.amount),
          blockNumber: claims.blockNumber,
          txHash: TxHash.fromString(claims.txHash),
          useRawAmount: true,
        }
      } catch (cause) {
        // Parse failure on attacker-controlled claim fields: persistent, so the wiring's retry
        // budget burns out quickly.
        return { ok: false, reason: "threw", cause }
      }

      try {
        // Register the sender with PXE before the verifier runs; without it the verifier returns
        // `not-yet-available` forever. Idempotent on the PXE side. Feature-detect the API:
        // `registerTaggingSecretSource` is v5-only; a 4.3.0 PXE uses `registerSender`.
        try {
          const pxe = deps.wallet.pxe as {
            registerTaggingSecretSource?: (args: unknown) => Promise<unknown>
            registerSender?: (sender: unknown) => Promise<unknown>
          }
          if (typeof pxe.registerTaggingSecretSource === "function") {
            await pxe.registerTaggingSecretSource({
              kind: "address-derived",
              sender: sdkClaims.sender,
            })
          } else {
            await pxe.registerSender!(sdkClaims.sender)
          }
        } catch (err) {
          deps.onRegistrationWarn?.(err)
        }

        const result = await deps.tokenService.verifyTransferClaims(sdkClaims)
        if (!result.ok) {
          // `mismatch` is the cryptographic rejection; `not-yet-available` / `threw` are transient
          // and map onto the receiver's `verifier-threw` defer.
          if (result.reason === "mismatch") return { ok: false, reason: "rejected" }
          return { ok: false, reason: "threw", cause: result.cause ?? new Error(result.reason) }
        }
        return {
          ok: true,
          event: {
            from: result.event.from.toString(),
            to: result.event.to.toString(),
            amount: result.event.amount.toString(),
            txHash: claims.txHash,
            blockNumber: result.event.blockNumber,
            requestId: result.event.requestId,
          },
        }
      } catch (cause) {
        return { ok: false, reason: "threw", cause }
      }
    },
  }
}
