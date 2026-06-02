/**
 * Owner-path deposit address generation (mobile glue).
 *
 * Replaces the synchronous `GET /deposit-address/:tag` round-trip: the device
 * derives its own deposit address at the next fresh ODD nonce (it already holds
 * every secret) and registers it with the gateway over the signed
 * `POST /register-address` endpoint, so the existing sweep poller watches it.
 *
 * Assembles the front-core owner-path services (allocator + registration + the
 * reveal-after-2xx flow) from mobile primitives: stealth keys derived from the
 * master secret, a viem L1 client for the on-chain usage scan, AsyncStorage for
 * the per-tag nonce hint, and the mobile secp256k1 signer.
 *
 * The returned promise RESOLVES only after the gateway's 2xx ack — the caller
 * reveals the address only on resolve, so a never-acked address is never shown
 * (the stranded-funds guard). On any failure it throws; the deterministic
 * allocator makes a retry address-stable (the same unused nonce is re-derived).
 */

import type { Address } from "viem"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  StealthDepositBytecode,
} from "@obsidion/l1-bridge"
import {
  StealthAddressAllocator,
  createViemAddressUsageProbe,
  createStorageNonceHintStore,
  StealthAddressRegistrationService,
  OwnerStealthAddressFlow,
  type AddressUsagePublicClient,
  type IStorageAdapter,
} from "@obsidion/front-core"

import { signAddressRegistration } from "@/utils/addressRegistrationAuth"

export interface OwnerDepositAddressDeps {
  /** Master secret key (as bigint) the user's stealth keys derive from. */
  secretKey: bigint
  /** The user's Aztec L2 address. */
  l2Address: string
  /** Gateway rollup id (pinned, bound into the signature). */
  rollupId: string
  gatewayUrl: string
  /** viem public client against L1 (the on-chain usage scan). */
  publicClient: AddressUsagePublicClient
  /** Derivation/config values — must equal the gateway's. */
  config: { factory: Address; token: Address; portal: Address; chainId: bigint }
  /** Backing store for the per-tag nonce hint (AsyncStorage on mobile). */
  storage: IStorageAdapter
}

/**
 * Allocate → derive → sign → register the owner's next deposit address. Resolves
 * with the watched address only on a 2xx ack; throws otherwise.
 */
export async function getOwnerDepositAddress(
  tag: string,
  deps: OwnerDepositAddressDeps,
): Promise<Address> {
  const stealth = deriveStealthKeys(deps.secretKey)
  const refundBase = deriveRefundBaseKeys(deps.secretKey)
  const viewingKeyNodeXpriv = extractViewingKeyNode(stealth.viewingPrivateKey).privateExtendedKey

  const allocator = new StealthAddressAllocator({
    probe: createViemAddressUsageProbe(deps.publicClient, deps.config.token),
    config: {
      factory: deps.config.factory,
      token: deps.config.token,
      portal: deps.config.portal,
      chainId: deps.config.chainId,
      bytecode: StealthDepositBytecode,
    },
    hintStore: createStorageNonceHintStore(deps.storage),
  })

  const flow = new OwnerStealthAddressFlow({
    allocator,
    registration: new StealthAddressRegistrationService(deps.gatewayUrl),
    rollupId: deps.rollupId,
    // The spending private key never leaves this closure.
    sign: (message) =>
      signAddressRegistration(stealth.spendingPrivateKey, message, stealth.spendingPublicKey),
  })

  const userKeys = {
    spendingPublicKey: stealth.spendingPublicKey,
    l2Address: deps.l2Address,
    viewingKeyNodeXpriv,
    refundBasePublicKey: refundBase.refundBasePublicKey,
  }

  const allocated = await flow.allocate(tag, userKeys)
  // Throws on any non-2xx → the caller does NOT set/reveal the address.
  await flow.register(tag, allocated)
  return allocated.derivation.depositAddress
}
