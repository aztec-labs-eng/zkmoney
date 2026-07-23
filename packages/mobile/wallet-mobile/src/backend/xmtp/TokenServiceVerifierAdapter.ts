/**
 * Mobile-side adapter that fulfills front-core's `ITokenTransferVerifier`
 * by parsing the primitive claims shape into the sdk's runtime Aztec
 * types and calling `TokenService.verifyTransferClaims` against the local
 * PXE.
 *
 * Two non-trivial invariants this adapter enforces:
 *
 *   1. `claims.useRawAmount = true` is mandated. The receiver passes the
 *      raw bigint string from the codec payload (`content.amount`), and
 *      this adapter packages it as a `bigint`. Without `useRawAmount`, the
 *      verifier would scale through `parseAmount` and a mis-configured
 *      adapter could end up storing a fractional / scaled amount that does
 *      not match what was cryptographically proven.
 *
 *   2. The returned `VerifiedTransferEvent` carries the SDK verifier's
 *      **decoded on-chain event values** — `event.from / to / amount /
 *      blockNumber` come from the actual `TransferEvent` log, not from
 *      the wire-supplied `claims`. The receiver's downstream
 *      defense-in-depth (`event.to === currentAccount.l2Address`,
 *      `event.from === claims.sender`) is therefore a real cross-check
 *      against on-chain values, not a tautology.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import type {
  ObsidionWallet,
  TokenService,
  TokenTransferEventClaims,
} from "@obsidion/sdk"
import type {
  ITokenTransferVerifier,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "@obsidion/front-core"
import { logger } from "@/utils/logger"

export class TokenServiceVerifierAdapter implements ITokenTransferVerifier {
  constructor(private readonly tokenService: TokenService, private wallet: ObsidionWallet) {}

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
      // Hex / bigint parse failure on attacker-controlled claim fields.
      // The receiver maps this to deferred("verifier-threw") which the
      // wiring retries until the soft budget exhausts and a final reject
      // lands. Acceptable for v1 — these failures are persistent so the
      // budget will burn out quickly.
      return { ok: false, reason: "threw", cause }
    }

    try {
      // Register the sender with PXE before the verifier runs. Without
      // this, PXE will not decrypt the on-chain TransferEvent into the
      // recipient's scope and the verifier will return
      // `not-yet-available` forever. Idempotent on the PXE side.
      // Feature-detect the API: `registerTaggingSecretSource` is nightly-only;
      // a v4-canonical boot's 4.3.0 PXE registers senders via `registerSender`.
      try {
        const pxe = this.wallet.pxe as any
        if (typeof pxe.registerTaggingSecretSource === "function") {
          await pxe.registerTaggingSecretSource({
            kind: "address-derived",
            sender: sdkClaims.sender,
          })
        } else {
          await pxe.registerSender(sdkClaims.sender)
        }
      } catch (err) {
        logger.warn(
          "[TokenServiceVerifierAdapter] sender registration failed; verify will still run but the event may not surface in this PXE scope",
          err,
        )
      }

      const sdkResult = await this.tokenService.verifyTransferClaims(sdkClaims)

      if (!sdkResult.ok) {
        // `mismatch` is the cryptographic-style rejection; the wiring
        // retries it a bounded number of times then synthesizes
        // verifier-rejected-final. `not-yet-available` and `threw` are
        // transient (PXE sync gap or infrastructure error) and the
        // wiring retries them without burning the bounded budget — we
        // map them onto front-core's `threw` outcome so the receiver
        // treats them as `verifier-threw` (transient defer).
        if (sdkResult.reason === "mismatch") {
          return { ok: false, reason: "rejected" }
        }
        return { ok: false, reason: "threw", cause: sdkResult.cause }
      }

      // Propagate the decoded on-chain event values — NOT the
      // wire-supplied claims. The verifier proved they're equal; the
      // receiver stores the on-chain side.
      return {
        ok: true,
        event: {
          from: sdkResult.event.from.toString(),
          to: sdkResult.event.to.toString(),
          amount: sdkResult.event.amount.toString(),
          txHash: claims.txHash,
          blockNumber: sdkResult.event.blockNumber,
        },
      }
    } catch (cause) {
      return { ok: false, reason: "threw", cause }
    }
  }
}
