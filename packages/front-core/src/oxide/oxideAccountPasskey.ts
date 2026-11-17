import { WalletError } from "@obsidion/core/errors"
import { WebAuthnAlphaAuthProvider, type AlphaAuthProvider } from "@obsidion/sdk"
import { bytesToHex } from "viem"
import type { AccountPasskey } from "./accountSignature"
import { toWebAuthnAuthArg } from "./oxideWebAuthn"

/** The account's passkey as OxideAccount verifies it; none for a provider that is not a passkey. */
export async function oxideAccountPasskey(
  provider: AlphaAuthProvider,
): Promise<AccountPasskey | undefined> {
  if (!(provider instanceof WebAuthnAlphaAuthProvider)) return undefined
  const [x, y] = await provider.getPubkeys()
  return {
    key: { qx: bytesToHex(x), qy: bytesToHex(y) },
    sign: async (challenge) => {
      const result = await provider.signChallenge(Buffer.from(challenge.slice(2), "hex"))
      const clientDataJSON = Buffer.from(result.clientDataJSON).toString("utf8")
      const challengeIndex = clientDataJSON.indexOf('"challenge":')
      const typeIndex = clientDataJSON.indexOf('"type":')
      if (challengeIndex < 0 || typeIndex < 0)
        throw new WalletError("invariant", "Passkey response is missing its challenge or type")
      return toWebAuthnAuthArg({
        signature: bytesToHex(result.signature),
        webauthn: {
          authenticatorData: bytesToHex(result.authenticatorData),
          clientDataJSON,
          challengeIndex,
          typeIndex,
        },
      })
    },
  }
}
