/**
 * The wallet sends a co-signature to the Vault, which checks the co-signer's key. The wallet checks
 * first that the answer names what it asked for, so a wrong answer fails before a proof, not after.
 */
import { WalletError } from "../errors"
import type { AddCardCosign, WithdrawCosign } from "./cardTypes"

/** Seconds a co-signature must still be good for when the wallet sends it: one proof and its wait. */
export const COSIGN_MIN_REMAINING_SECONDS = 60

function fresh(expiry: bigint, nowSeconds: number): void {
  if (expiry < BigInt(nowSeconds) + BigInt(COSIGN_MIN_REMAINING_SECONDS))
    throw new WalletError("card.refused", "cosign expires too soon", {
      data: { reason: "COSIGN_EXPIRED" },
    })
}

export function checkWithdrawCosign(
  asked: bigint,
  cosign: WithdrawCosign,
  nowSeconds: number,
): WithdrawCosign {
  if (cosign.amount !== asked)
    throw new WalletError("card.refused", "cosign names another amount", {
      data: { reason: "COSIGN_MISMATCH" },
    })
  fresh(cosign.expiry, nowSeconds)
  return cosign
}

export function checkAddCardCosign(
  asked: { cardHash: bigint; retire: bigint },
  cosign: AddCardCosign,
  nowSeconds: number,
): AddCardCosign {
  if (cosign.cardHash !== asked.cardHash || cosign.retire !== asked.retire)
    throw new WalletError("card.refused", "cosign names another card", {
      data: { reason: "COSIGN_MISMATCH" },
    })
  fresh(cosign.expiry, nowSeconds)
  return cosign
}
