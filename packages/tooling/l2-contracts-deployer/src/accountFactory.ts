/**
 * On-chain validation of the OxideAccountFactory before ClaimFPC binds it. Oxide owns the factory
 * on every network and their manifest is the only source. ClaimFPC's address commits to it, so a
 * bad value cannot be fixed in place: it costs another ClaimFPC and the L1 funders that pay it.
 * Validation therefore runs before the deploy: live chain id, code at the factory and its
 * implementation, and the factory's own address derivation matching the local one the wallets use.
 */

import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import { OxideAccountFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import type { Address, Hex } from "viem"

/**
 * The manifest's accountFactory, or a failure naming the ownership gate. Mainnet's manifest
 * carries a zero placeholder until oxide ships their ERC-4337 stack there. The deploy pipeline's
 * pre-terraform gate (packages/tooling/deployctl/bash/contracts/check_manifest_factory.sh) mirrors this check in shell.
 */
export function requireManifestFactory(value: unknown): string {
  try {
    return requireNonZeroL1Address(value, "accountFactory")
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      "oxide manifest carries no usable accountFactory — oxide owns the factory on every " +
        `network, and this deploy stays blocked until their manifest ships the field (${detail})`,
    )
  }
}

/** The subset of a viem PublicClient the validator touches — injectable for tests. */
export interface FactoryChainReader {
  getChainId(): Promise<number>
  getCode(args: { address: Address }): Promise<Hex | undefined>
  readContract(args: {
    address: Address
    abi: typeof OxideAccountFactoryAbi
    functionName: "implementation" | "predictAccountAddress"
    args?: readonly [Address]
  }): Promise<Address>
}

// Arbitrary: the derivation check compares the factory's own answer against ours, so any address
// works. Lower-case, which is what its EIP-55 checksum is — viem rejects a mis-cased address.
const PROBE_BOOTSTRAP: Address = "0x00000000000000000000000000000000000000ff"

/** Checks the factory and returns the implementation its accounts are clones of. */
export async function validateFactoryOnChain(
  client: FactoryChainReader,
  factory: Address,
  expectedChainId: number,
): Promise<Address> {
  const chainId = await client.getChainId()
  if (chainId !== expectedChainId) {
    throw new Error(
      `L1 RPC serves chain ${chainId}, this deployment declares ${expectedChainId} — refusing`,
    )
  }
  // "0x" guards the raw eth_getCode empty encoding; viem maps it to undefined, injected readers
  // may not.
  const factoryCode = await client.getCode({ address: factory })
  if (!factoryCode || factoryCode === "0x") {
    throw new Error(`factory ${factory} reports no code`)
  }
  const implementation = await client.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "implementation",
  })
  const implementationCode = await client.getCode({ address: implementation })
  if (!implementationCode || implementationCode === "0x") {
    throw new Error(`factory ${factory} implementation ${implementation} reports no code`)
  }
  const onchain = await client.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: "predictAccountAddress",
    args: [PROBE_BOOTSTRAP],
  })
  const local = predictAccountAddressLocally(factory, PROBE_BOOTSTRAP)
  if (onchain.toLowerCase() !== local.toLowerCase()) {
    throw new Error(
      `address derivation mismatch: factory says ${onchain}, local derivation says ${local}`,
    )
  }
  return implementation
}
