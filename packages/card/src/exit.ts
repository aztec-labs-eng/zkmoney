// Independent withdrawal state, read from the chain alone (design 6.6): no Card System service is involved.
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { siloNullifier } from "@aztec-labs/stdlib/hash"
import { computeAppNullifierHidingKey } from "@aztec-labs/stdlib/keys"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"

/** The separator of the exit nullifiers, "exit" (`DOM_SEP_EXIT` in the Vault). */
export const DOM_SEP_EXIT = 0x65786974
export const EXIT_OPEN = 1n
export const EXIT_DONE = 2n
/** The Vault checks exits one by one, so it holds at most this many numbered exits in this client's search. */
export const MAX_EXITS = 16
/** `EXIT_DELAY` of the Vault: 42 days from the recorded time of the request. */
export const EXIT_DELAY_SECONDS = 42n * 24n * 3600n
/** The Vault records a direct change at the anchor time plus this window. */
export const REQUEST_WINDOW_SECONDS = 180n

export type NullifierReader = {
  getNullifierMembershipWitness(block: "latest", nullifier: Fr): Promise<unknown | undefined>
}

export type ExitProgress =
  | { kind: "none"; nextIndex: number }
  /** Exit `openIndex` has no done nullifier: finish it before a new request. */
  | { kind: "open"; openIndex: number }

/**
 * The next exit index of a Vault. Exits are numbered. The open nullifier of exit `i` exists once exit `i` was
 * requested, and its done nullifier once exit `i` was paid in full. `nextIndex` is the number of open nullifiers,
 * and the exit before it must be done.
 */
export async function exitProgress(
  node: NullifierReader,
  vault: AztecAddress,
  vaultSecretKey: Fr,
): Promise<ExitProgress> {
  const siloed = await exitNullifier(vault, vaultSecretKey)
  const exists = async (kind: bigint, index: number) =>
    (await node.getNullifierMembershipWitness("latest", await siloed(kind, index))) !== undefined
  let count = 0
  while (count < MAX_EXITS && (await exists(EXIT_OPEN, count))) count++
  if (count === 0) return { kind: "none", nextIndex: 0 }
  if (await exists(EXIT_DONE, count - 1)) return { kind: "none", nextIndex: count }
  return { kind: "open", openIndex: count - 1 }
}

/** The siloed nullifier that marks exit `index` of the Vault as open (`EXIT_OPEN`) or done (`EXIT_DONE`). */
export async function exitNullifier(vault: AztecAddress, vaultSecretKey: Fr) {
  const { masterNullifierHidingSecretKey } = await deriveKeys(vaultSecretKey)
  const nhkApp = await computeAppNullifierHidingKey(masterNullifierHidingSecretKey, vault)
  return async (kind: bigint, index: number): Promise<Fr> =>
    siloNullifier(
      vault,
      await poseidon2HashWithSeparator([nhkApp, new Fr(kind), new Fr(BigInt(index))], DOM_SEP_EXIT),
    )
}

/** When an exit recorded at `recordedAt` pays out. */
export const exitPayoutAt = (recordedAt: bigint): bigint => recordedAt + EXIT_DELAY_SECONDS
