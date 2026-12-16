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
import { buildAlphaBindProof, type ObsidionAccount } from "@obsidion/sdk"
import type { CardAuthSigner } from "./cardPorts"

/**
 * The wallet's alpha account, signing with the session's passkey provider. The proof carries the
 * account's instance data (class ID, salt, public keys) and the whole auth witness, whose passkey-set
 * slots hash to the account's `immutables_hash`. The server rebuilds the address, finds the signing
 * key in the set, and checks the signature over the field (`verifyAlphaBind`, RI-8).
 */
export function alphaBindSigner(args: {
  account: ObsidionAccount
  masterSecret(): Promise<Fr>
}): CardAuthSigner {
  const { account } = args
  return {
    account: account.getAddress().toString(),
    masterSecret: args.masterSecret,
    signBind: (field): Promise<BindProof> => buildAlphaBindProof(account, field),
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
