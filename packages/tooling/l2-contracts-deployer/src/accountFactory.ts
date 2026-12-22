import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import { OxideAccountFactoryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import type { Address, Hex } from "viem"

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

const PROBE_BOOTSTRAP: Address = "0x00000000000000000000000000000000000000ff"

export async function validateFactoryOnChain(
  client: FactoryChainReader,
  factory: Address,
  expectedChainId: number,
): Promise<void> {
  const chainId = await client.getChainId()
  if (chainId !== expectedChainId) {
    throw new Error(
      `L1 RPC serves chain ${chainId}, this deployment declares ${expectedChainId} — refusing`,
    )
  }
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
}
