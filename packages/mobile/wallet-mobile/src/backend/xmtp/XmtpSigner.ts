/**
 * XmtpSigner — wraps the secp256k1 key derived from the user's Aztec secret
 * as an XMTP Signer. Fed into `Client.create(signer, …)` at inbox registration
 * time.
 *
 * Compromise model: the XMTP identity is deterministic from the Aztec secret,
 * so a leak of that secret implies a leak of the XMTP identity. This is
 * intentional and already accepted in the XMTP brainstorm doc.
 */

import { PublicIdentity, type Signer, type SignedData } from "@xmtp/react-native-sdk"
import type { Fr } from "@aztec/aztec.js/fields"

import { deriveXmtpSigner, signEip191, type XmtpSignerMaterial } from "@obsidion/sdk"

/**
 * Build a signer for XMTP from the wallet's Aztec secret.
 *
 * The returned object conforms to the XMTP Signer interface:
 *   - getIdentifier() → PublicIdentity wrapping the EIP-55 derived address
 *   - signerType()    → 'EOA' (pure key pair, not a smart contract wallet)
 *   - signMessage()   → EIP-191 `personal_sign` produced locally, no
 *                        passkey / WebAuthn fields needed
 *
 * The underlying key material is also returned so downstream code can reuse
 * it (e.g. the registry POST signs with the same key).
 */
export interface XmtpSignerBundle {
  signer: Signer
  material: XmtpSignerMaterial
}

export function createXmtpSignerFromSecret(secret: Fr): XmtpSignerBundle {
  const material = deriveXmtpSigner(secret.toBigInt())

  const signer: Signer = {
    getIdentifier: async () => new PublicIdentity(material.address, "ETHEREUM"),
    getChainId: () => undefined,
    getBlockNumber: () => undefined,
    signerType: () => "EOA",
    signMessage: async (message: string): Promise<SignedData> => {
      const signature = signEip191(material.privateKey, message)
      return { signature }
    },
  }

  return { signer, material }
}

/** The bootstrap EOA surface the signer needs. Structural: front-core's viem is a different instance. */
export interface BootstrapAccount {
  address: `0x${string}`
  signMessage(args: { message: string }): Promise<`0x${string}`>
}

/** The wallet's bootstrap EOA as an XMTP signer, for `client.addAccount`. */
export function createBootstrapSigner(bootstrap: BootstrapAccount): Signer {
  return {
    getIdentifier: async () => new PublicIdentity(bootstrap.address, "ETHEREUM"),
    getChainId: () => undefined,
    getBlockNumber: () => undefined,
    signerType: () => "EOA",
    signMessage: async (message: string): Promise<SignedData> => ({
      signature: await bootstrap.signMessage({ message }),
    }),
  }
}
