/**
 * P-256 precompile preflight. OxideAccount verifies WebAuthn through OZ's
 * `P256.verify`, which calls the EIP-7951 / RIP-7212 precompile at 0x100 and only
 * falls back to a ~330k-gas Solidity path when it's absent — far over the op's
 * verificationGasLimit, so a precompile-less chain reverts every onboarding with an
 * opaque `AA23 reverted` (out-of-gas in validation). Production (Osaka) ships the
 * precompile; anvil ships it only under `--odyssey`. The service probes at startup
 * and fails closed rather than silently stranding every onboarding.
 */

import { type Address, type Hex, type PublicClient, concatHex } from "viem"
import { OxidePaymasterAbi } from "@oxide/l1-contracts"

export const P256_VERIFY_PRECOMPILE: Address = "0x0000000000000000000000000000000000000100"

// A fixed valid P-256 signature (msgHash ‖ r ‖ s ‖ qx ‖ qy). The precompile returns
// 32-byte `0x..01` when present, empty calldata when absent. Used only to probe support.
export const P256_PROBE_INPUT: Hex = concatHex([
  "0x0b92600a3fc4f95111f4db01f5fff1d12fe27e40eb0d5ed003eca1746f890f9b",
  "0x881b0bf21e93b9d34dad9aa4258ebec86511cd417a77436689005006fef395db",
  "0x57e868579b1a3910ed9c8749f92948479afb2ff15c4904be4528ac00f3262a02",
  "0x946ae9bb523d43b8fbbe919389395edcacc95308085c450db20e3c0149a6b415",
  "0xa13929f9cf60c8b9f706c77cbca623dd430029547228f6315345f706c1b35709",
])

/** True when the chain has a working P-256 verify precompile at 0x100. */
export async function hasP256Precompile(publicClient: PublicClient): Promise<boolean> {
  const { data } = await publicClient.call({ to: P256_VERIFY_PRECOMPILE, data: P256_PROBE_INPUT })
  return !!data && data !== "0x" && BigInt(data) === 1n
}

/**
 * True when `bundler` is allowlisted on the OxidePaymaster. The paymaster's
 * `_validatePaymasterUserOp` rejects any `handleOps` whose `tx.origin` isn't in its
 * `$allowedBundler` set, so an un-allowlisted bundler EOA reverts every sponsored op.
 */
export async function isBundlerAllowlisted(
  publicClient: PublicClient,
  paymaster: Address,
  bundler: Address,
): Promise<boolean> {
  return (await publicClient.readContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: "$allowedBundler",
    args: [bundler],
  } as any)) as boolean
}

/**
 * The OxidePaymaster's configured verifying signer. `_validatePaymasterUserOp` recovers the
 * sponsorship signature and checks it against this address, so if it differs from the
 * operator's paymaster signer (a wrong key, or a paymaster redeployed under a new signer)
 * every sponsored op reverts at validation. Returned (not compared) so the caller can name
 * both sides in the failure message.
 */
export async function readPaymasterSigner(
  publicClient: PublicClient,
  paymaster: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: "signer",
  } as any)) as Address
}

/** Case-insensitive address equality for the paymaster-signer preflight (checksummed vs lowercase). */
export function paymasterSignerMatches(onChainSigner: Address, expectedSigner: Address): boolean {
  return onChainSigner.toLowerCase() === expectedSigner.toLowerCase()
}
