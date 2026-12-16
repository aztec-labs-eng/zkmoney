import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import { pubkeyHexOf } from "../../obsidion/alpha/account/alphaPasskeySet.js"

/** What the Card System's alpha verifier reads (`verifyAlphaBind`), and a little more for a reader of the body. */
export interface AlphaBindProof {
  accountKind: "alpha"
  /** The class ID of the account contract (Fr hex). It fixes the signature scheme. */
  classId: string
  signingPublicKey: string
  salt: string
  publicKeys: string
  immutablesHash: string
  /** The passkey set's 8 slots (Fr hex), which hash to `immutablesHash`. */
  passkeySet: string[]
  /** The 500 fields of the auth witness, each as 32 bytes big-endian, concatenated, as hex. */
  witness: string
  /** The signature bytes of the witness (r || s), as hex. */
  signature: string
}

const witnessHex = (witness: readonly Fr[]): string =>
  witness.map((v) => v.toBuffer().toString("hex")).join("")

/**
 * Signs `field` with the account's passkey provider and describes the account for the Card System's
 * verifier: the address is rebuilt from the class, the salt, the public keys and the passkey set, and
 * the witness key must be in that set (SH-SFR-17).
 */
export async function buildAlphaBindProof(
  account: Pick<ObsidionAccount, "getAuthProvider" | "getContractInstance" | "getPasskeySet">,
  field: bigint,
): Promise<AlphaBindProof> {
  const provider = account.getAuthProvider()
  const witness = await provider.createAuthWit(new Fr(field))
  const instance = await account.getContractInstance()
  const set = await account.getPasskeySet()
  return {
    accountKind: "alpha",
    classId: instance.currentContractClassId.toString(),
    signingPublicKey: await pubkeyHexOf(provider),
    salt: instance.salt.toString(),
    publicKeys: instance.publicKeys.toString(),
    immutablesHash: set.immutablesHash.toString(),
    passkeySet: set.slots.map((slot) => slot.toString()),
    witness: witnessHex(witness.witness),
    signature: witness.witness
      .slice(64, 128)
      .map((v) => Number(v.toBigInt()).toString(16).padStart(2, "0"))
      .join(""),
  }
}
