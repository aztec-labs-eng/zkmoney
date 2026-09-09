/**
 * The wallet's bootstrap EOA as an XMTP Signer. It is the inbox's only identity, so senders reach
 * the wallet by the address the oxide account publishes as `bootstrapOwner()`. Signs EIP-191
 * `personal_sign` locally; no passkey involved.
 */

import { PublicIdentity, type Signer, type SignedData } from "@xmtp/react-native-sdk"

/** The bootstrap EOA surface the signer needs. Structural: front-core's viem is a different instance. */
export interface BootstrapAccount {
  address: `0x${string}`
  signMessage(args: { message: string }): Promise<`0x${string}`>
}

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
