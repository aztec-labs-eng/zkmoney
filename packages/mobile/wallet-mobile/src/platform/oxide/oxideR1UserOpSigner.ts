/**
 * The r1/passkey `signUserOpHash` an ONBOARDED OxideAccount validates. Post-handover
 * the account rejects a bootstrap-k1 sig (AA24) and only accepts a WebAuthn assertion
 * by an installed r1 key, encoded `bytes32(keyIndex) ++ abi.encode(WebAuthnAuth)`.
 *
 * The assertion signs over the raw userOpHash as its challenge (matching the account's
 * `WebAuthn.verify(abi.encodePacked(hash), …)`). The signing key's on-chain index is
 * resolved by matching the device passkey's `qx` against `getAuthKeys` — correct even
 * after a key rotation, and a fail-loud when the passkey isn't installed (a doomed sig).
 */
import type { Hex } from "viem"
import { type AuthKeyEntry, encodeR1UserOpSignature } from "@oxide/l1-contracts"
import type { PasskeyAPIMobile } from "../passkey/PasskeyAPIMobile"
import { pubkeyToR1KeyArg, toWebAuthnAuthArg } from "@obsidion/front-core"

export interface OxideR1UserOpSignerDeps {
  passkey: Pick<PasskeyAPIMobile, "sign">
  /** The onboarding passkey's credentialId — signs without a discovery sheet. */
  credentialId: string
  /** The passkey's stored `x‖y` public key; locates its on-chain authKey index. */
  pubkey: string
  /** The account's installed r1 keys (OxideAccount.getAuthKeys). */
  getAuthKeys: () => Promise<readonly AuthKeyEntry[]>
}

export function makeOxideR1UserOpSigner(
  deps: OxideR1UserOpSignerDeps,
): (userOpHash: Hex) => Promise<Hex> {
  return async (userOpHash) => {
    const { qx } = pubkeyToR1KeyArg(deps.pubkey)
    const keyIndex = (await deps.getAuthKeys()).findIndex(
      (k) => k.key.qx.toLowerCase() === qx.toLowerCase(),
    )
    if (keyIndex < 0) {
      throw new Error("oxide r1 signer: device passkey is not an installed auth key on the account")
    }
    const assertion = await deps.passkey.sign(userOpHash, deps.credentialId)
    return encodeR1UserOpSignature(BigInt(keyIndex), toWebAuthnAuthArg(assertion))
  }
}
