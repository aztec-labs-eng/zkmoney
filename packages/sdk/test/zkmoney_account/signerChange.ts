import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { computeOuterAuthWitHash } from "@aztec/stdlib/auth-witness"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ChainInfo } from "@aztec/entrypoints/interfaces"

/** `SIGNER_OP_ADD` and `SIGNER_OP_REMOVE` in `contracts/libs/revocable-signers/src/lib.nr`. */
export const SIGNER_OP_ADD = new Fr(1n)
export const SIGNER_OP_REMOVE = new Fr(2n)

/** `DOM_SEP__SIGNER_CHANGE`, "SIGNER_CHANGE" as bytes. Wider than a JS number, so it is prepended as a field. */
const DOM_SEP_SIGNER_CHANGE = new Fr(0x5349474e45525f4348414e4745n)

/** `compute_signer_change_hash` in the revocable-signers library. */
export function signerChangeHash(op: Fr, keyCommitment: Fr): Promise<Fr> {
  return poseidon2Hash([DOM_SEP_SIGNER_CHANGE, op, keyCommitment])
}

/** What the original key signs for `add_signer` and `remove_signer`: the change bound to the account, chain and version. */
export async function signerChangeAuthWitHash(
  account: AztecAddress,
  chainInfo: ChainInfo,
  op: Fr,
  keyCommitment: Fr,
): Promise<Fr> {
  return computeOuterAuthWitHash(
    account,
    chainInfo.chainId,
    chainInfo.version,
    await signerChangeHash(op, keyCommitment),
  )
}
