/**
 * The account side of the card auth bind (SH-SFR-17): signing `bindFieldOf(cardBindMessage(...))` with the
 * account's own signing key, and giving the Card System what its account verifier needs to tie that key
 * to the account's address.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import type { PublicKeys } from "@aztec-labs/aztec.js/keys"
import type { BindProof } from "@obsidion/front-core/headless"
import { pubkeyHexOf, type ObsidionAccount } from "@obsidion/sdk"
import type { CardAuthSigner } from "./cardPorts"

/** Where the passkey-set slots start in an alpha account's auth witness (`PASSKEY_SET_INDEX`). */
const ALPHA_SLOTS_AT = 485
/** Where the signing key's scheme data starts in the witness: after the key's x and y. */
const ALPHA_SIGNATURE_AT = 64

const hexOfBytes = (values: readonly Fr[]): string =>
  values.map((v) => Number(v.toBigInt()).toString(16).padStart(2, "0")).join("")

/**
 * The wallet's alpha account, signing with the session's passkey provider. The proof carries the
 * account's instance data (salt, public keys, the passkey set's hash and slots) and the whole witness:
 * the server rebuilds the address from them, finds the signing key in the set, and checks the
 * signature over the field. The Card System's verifier for kind `alpha` is not built yet (RI-8).
 */
export function alphaBindSigner(args: {
  account: ObsidionAccount
  masterSecret(): Promise<Fr>
}): CardAuthSigner {
  const { account } = args
  return {
    account: account.getAddress().toString(),
    masterSecret: args.masterSecret,
    async signBind(field): Promise<BindProof> {
      const provider = account.getAuthProvider()
      const witness = await provider.createAuthWit(new Fr(field))
      const instance = await account.getContractInstance()
      const set = await account.getPasskeySet()
      const slots = set.slots.map((s) => s.toString())
      return {
        accountKind: "alpha",
        signingPublicKey: await pubkeyHexOf(provider),
        salt: instance.salt.toString(),
        publicKeys: instance.publicKeys.toString(),
        immutablesHash: instance.immutablesHash.toString(),
        signature: hexOfBytes(witness.witness.slice(ALPHA_SIGNATURE_AT, ALPHA_SLOTS_AT)),
        passkeySlots: slots,
        witness: hexOfBytes(witness.witness),
      }
    },
  }
}

/** A Schnorr account, as the sandbox's test accounts are: the key signs the field directly. */
export function schnorrBindSigner(args: {
  account: string
  masterSecret: Fr
  signingKey: GrumpkinScalar
  salt: Fr
  publicKeys: PublicKeys
  immutablesHash?: Fr
}): CardAuthSigner {
  const schnorr = new Schnorr()
  return {
    account: args.account,
    masterSecret: () => Promise.resolve(args.masterSecret),
    async signBind(field): Promise<BindProof> {
      const key = await schnorr.computePublicKey(args.signingKey)
      const signature = await schnorr.constructSignature(new Fr(field), args.signingKey)
      return {
        accountKind: "schnorr",
        signingPublicKey: `${key.x.toBuffer().toString("hex")}${key.y.toBuffer().toString("hex")}`,
        salt: args.salt.toString(),
        publicKeys: args.publicKeys.toString(),
        ...(args.immutablesHash ? { immutablesHash: args.immutablesHash.toString() } : {}),
        signature: signature.toBuffer().toString("hex"),
      }
    },
  }
}
