/**
 * Mobile-side adapter that fulfills front-core's `ITokenTransferVerifier`
 * by parsing the primitive envelope/claims shapes into the sdk's runtime
 * Aztec types and calling
 * `TokenService.consumeTransferEventAndVerifyClaims` against the local PXE.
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
 *   2. `claims.txHash` is always supplied (the receiver passes it from
 *      `content.offchainEvent.txHash`). This closes the verifier's optional
 *      txHash branch and makes the synthesized `VerifiedTransferEvent.txHash`
 *      authoritative.
 *
 * The verifier currently returns only `boolean`. When it returns `true`,
 * the function has internally proven that `claims.{sender, recipient,
 * amount, contractAddress, blockNumber, txHash}` all match the decrypted
 * on-chain `TransferEvent`. The adapter therefore synthesizes
 * `VerifiedTransferEvent` from those validated claims; the receiver's
 * defense-in-depth checks (`event.to === currentAccount.l2Address`,
 * `event.from === claims.sender`) catch adapter misconfiguration.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import type {
  ObsidionWallet,
  TokenService,
  TokenTransferEventClaims,
  TokenTransferEventMessage,
} from "@obsidion/sdk"
import type {
  ITokenTransferVerifier,
  OffchainTransferEnvelope,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "@obsidion/front-core"

export class TokenServiceVerifierAdapter implements ITokenTransferVerifier {
  constructor(private readonly tokenService: TokenService, private wallet: ObsidionWallet) {}

  async verify(
    envelope: OffchainTransferEnvelope,
    claims: TransferEventClaimsEnvelope,
  ): Promise<
    | { ok: true; event: VerifiedTransferEvent }
    | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
  > {
    let message: TokenTransferEventMessage
    let sdkClaims: TokenTransferEventClaims
    try {
      message = {
        ciphertext: envelope.ciphertext.map((hex) => Fr.fromString(hex)),
        recipient: AztecAddress.fromString(envelope.recipient),
        contractAddress: AztecAddress.fromString(envelope.contractAddress),
        txHash: TxHash.fromString(envelope.txHash),
        anchorBlockTimestamp: BigInt(envelope.anchorBlockTimestamp),
        blockNumber: envelope.blockNumber,
      }
      sdkClaims = {
        sender: AztecAddress.fromString(claims.sender),
        recipient: AztecAddress.fromString(claims.recipient),
        amount: BigInt(claims.amount),
        blockNumber: claims.blockNumber,
        txHash: TxHash.fromString(claims.txHash),
        useRawAmount: true,
      }
    } catch (cause) {
      // Hex / bigint parse failure on attacker-controlled fields. The
      // receiver maps this to deferred("verifier-threw") which the wiring
      // retries until the soft budget exhausts and a final reject lands.
      // Acceptable for v1 — these failures are persistent so the budget
      // will burn out quickly.
      return { ok: false, reason: "threw", cause }
    }

    try {
      // Register the sender with PXE BEFORE consume. Without this, PXE will
      // decrypt the event for `getPrivateEvents` (so the verifier match
      // succeeds and consume returns true) but will silently refuse to
      // ingest the spendable note via `offchain_receive`. The result is
      // an "accepted" receive whose balance never moves.
      //
      // Same pattern as `TokenBridgeService.ts:35` registers the relayer
      // and `SenderDiscoveryService.ts:107` registers discovered senders.
      // Idempotent on PXE side; cheap to repeat.
      try {
        // await this.tokenService.registerSender(sdkClaims.sender)
        await this.wallet.pxe.registerSender(sdkClaims.sender)
      } catch (err) {
        console.warn(
          "[TokenServiceVerifierAdapter] registerSender failed; consume will still run but the note may not ingest",
          err,
        )
      }

      const ok = await this.tokenService.consumeTransferEventAndVerifyClaims(message, sdkClaims)

      if (!ok) return { ok: false, reason: "rejected" }
      return {
        ok: true,
        event: {
          from: claims.sender,
          to: claims.recipient,
          amount: claims.amount,
          txHash: claims.txHash,
          blockNumber: claims.blockNumber,
        },
      }
    } catch (cause) {
      return { ok: false, reason: "threw", cause }
    }
  }
}
