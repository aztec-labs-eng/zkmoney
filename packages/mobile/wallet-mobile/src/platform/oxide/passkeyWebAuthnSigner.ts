/**
 * A one-shot OxideWebAuthnSigner backed by the current account's stored passkey.
 * Loads the passkey public key (→ oxide R1 key) up front; `sign` drives the native
 * passkey ceremony over the sponsored userOpHash and maps the result into the
 * on-chain WebAuthnAuthArg.
 */

import type { Hex } from "viem"
import { AccountStorage } from "@obsidion/front-core"

import { PasskeyAPIMobile } from "../passkey/PasskeyAPIMobile"
import { type OxideWebAuthnSigner, pubkeyToR1KeyArg, toWebAuthnAuthArg } from "./oxideWebAuthn"

export async function createPasskeyWebAuthnSigner(): Promise<OxideWebAuthnSigner> {
  const data = await AccountStorage.get().getWebAuthnDataForCurrentAccount()
  if (!data) throw new Error("a1 registration: no passkey registered for the current account")
  const r1Key = pubkeyToR1KeyArg(data.pubkey)
  const passkeyAPI = new PasskeyAPIMobile()
  const mode = data.authenticatorType ?? "platform"
  return {
    getR1Key: () => r1Key,
    sign: async (challenge: Hex) => {
      const result = await passkeyAPI.sign(challenge, data.credentialId, { mode })
      return toWebAuthnAuthArg(result)
    },
  }
}
