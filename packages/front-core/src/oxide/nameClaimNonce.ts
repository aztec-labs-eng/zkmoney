/**
 * The nonce of this wallet's NameClaim. ClaimFPC's NameClaim gate admits only a claim whose nonce
 * is `nameClaimNonce(user, r)`, so the wallet picks the nonce: `r` derives from the master secret,
 * the name and the reservation's attempt number, and a restored wallet finds it again by trying
 * each attempt against the name and the nonce the Registry logged.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { NameClaimResponse } from "@obsidion/core/types"
import { nameClaimNonce } from "@obsidion/sdk"
import { toHex, type Hex } from "viem"
import { claimRefusalReason, type AccountServiceClient } from "./accountServiceClient"
import { deriveNameClaimR, type FieldLike } from "./oxideAccountKeys"

/** How many attempts one wallet has per name: each holds a nonce no other claim may reuse. */
export const NAME_CLAIM_ATTEMPTS = 32

/** The `r` of the attempt whose nonce for `user` is the claim's; undefined when no attempt gives it. */
export async function nameClaimR(
  masterSecret: FieldLike,
  user: AztecAddress,
  claim: { nameHash: Hex; nonce: bigint },
): Promise<Fr | undefined> {
  for (let attempt = 0; attempt < NAME_CLAIM_ATTEMPTS; attempt++) {
    const r = deriveNameClaimR(masterSecret, claim.nameHash, attempt)
    if (BigInt(toHex(await nameClaimNonce(user, r))) === claim.nonce) return r
  }
  return undefined
}

/**
 * Asks the account service for the claim of `nameHash` for `userAddress`, over the nonce of the
 * first attempt that no claim holds. A nonce is taken once a claim of this name was replaced or
 * spent, so the next attempt's is asked.
 */
export async function signNameClaim(
  accountService: Pick<AccountServiceClient, "signDomain">,
  masterSecret: FieldLike,
  l2Address: Hex,
  claim: { nameHash: Hex; userAddress: Hex },
): Promise<NameClaimResponse> {
  const user = AztecAddress.fromStringUnsafe(l2Address)
  for (let attempt = 0; ; attempt++) {
    const r = deriveNameClaimR(masterSecret, claim.nameHash, attempt)
    const nonce = toHex(await nameClaimNonce(user, r))
    try {
      return await accountService.signDomain({ ...claim, nonce })
    } catch (err) {
      const last = attempt + 1 >= NAME_CLAIM_ATTEMPTS
      if (last || claimRefusalReason(err) !== "claim_nonce_taken") throw err
    }
  }
}
