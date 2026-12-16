import type { PasskeyAssertion, PasskeySigner, P256PublicKey } from "@obsidion/card"
import type { AlphaAuthProvider } from "@obsidion/sdk"
import { WebAuthnAlphaAuthProvider } from "@obsidion/sdk"
import { WalletError } from "@obsidion/front-core"

const bytesOf = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"))

/**
 * The real passkey signer of the session as the card package's `PasskeySigner`. It signs the bind challenge with the
 * account's own passkey, the same ceremony as a transaction signature.
 */
export async function walletPasskey(provider: AlphaAuthProvider): Promise<PasskeySigner> {
  if (!(provider instanceof WebAuthnAlphaAuthProvider)) {
    throw new WalletError("wallet.notReady", "The card needs a passkey session.")
  }
  const [x, y] = await provider.getPubkeys()
  const set = await provider.getPasskeySet()
  const key = (hex: string): P256PublicKey => ({
    x: bytesOf(hex.slice(0, 64)),
    y: bytesOf(hex.slice(64)),
  })
  return {
    publicKey: { x: new Uint8Array(x), y: new Uint8Array(y) },
    passkeySet: set.keys.map(key),
    async signChallenge(challenge): Promise<PasskeyAssertion> {
      const result = await provider.signChallenge(Buffer.from(challenge))
      return {
        signature: new Uint8Array(result.signature),
        authenticatorData: new Uint8Array(result.authenticatorData),
        clientDataJSON: new Uint8Array(result.clientDataJSON),
      }
    },
  }
}
