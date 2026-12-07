import { describe, expect, it } from "vitest"
import type { Address, PublicClient } from "viem"
import { secp256k1 } from "@noble/curves/secp256k1"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  readResolverDeployments,
  type ResolverDeploymentSource,
} from "../../src/oxide/resolverPayments"

// The chain reads run for real against an L1 client fake that answers the registry's and the
// factories' getters. `failing` names a factory whose implementation read fails.

const DAI_PORTAL = "0xda10000000000000000000000000000000000001"
const SUSDS_PORTAL = "0x5005000000000000000000000000000000000002"
const DAI_TABLE = "0xda20000000000000000000000000000000000003"
const SUSDS_TABLE = "0x5006000000000000000000000000000000000004"
const DAI_FACTORY = "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"
const SUSDS_FACTORY = "0x4a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b"
const DAI_IMPLEMENTATION = "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"
const SUSDS_IMPLEMENTATION = "0x6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"
const ACCOUNT_FACTORY = "0x8b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c"
const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const OPERATOR = "0x0e00000000000000000000000000000000000003"
const RECOVERY_ACCOUNT = "0x4444444444444444444444444444444444444444" as Address
const RECIPIENT = AztecAddress.fromStringUnsafe(
  "0x0aa1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f",
)
const ROLLUP_VERSION = 4127419662n
const RPC_DOWN = new Error("rpc down")

const point = (scalar: bigint) => {
  const p = secp256k1.ProjectivePoint.BASE.multiply(scalar).toAffine()
  return { x: p.x, y: p.y }
}
const STEALTH_PUBLIC = point(0x1f2e3d4c5b6a79881726354453627180918273645546372819a0b1c2d3e4f5a6n)
const RESOLVER_PUBLIC = point(0x0a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20212223242526272829n)

const daiTuple = {
  portal: DAI_PORTAL,
  sipaFactory: DAI_FACTORY,
  forwardingTable: DAI_TABLE,
  accountFactory: ACCOUNT_FACTORY,
  accountMetadataRegistry: REGISTRY,
} as unknown as OxideEnvTuple
const DAI = { address: DAI_PORTAL, symbol: "DAI", decimals: 18 } as const
const sources: ResolverDeploymentSource[] = [
  { tuple: daiTuple, tokens: [DAI] },
  {
    tuple: {
      ...daiTuple,
      portal: SUSDS_PORTAL,
      sipaFactory: SUSDS_FACTORY,
      forwardingTable: SUSDS_TABLE,
    },
    tokens: [DAI],
  },
]

/**
 * An L1 client whose account record routes through the DAI forwarding table. The implementation
 * read of `factory` fails, or never answers.
 */
function l1(factory?: string, read: "fails" | "hangs" = "fails"): PublicClient {
  const answers: Record<string, (address: string) => unknown> = {
    hasUserRecord: () => true,
    getUserRecord: () => ({
      l2Address: RECIPIENT.toString(),
      rollupVersion: ROLLUP_VERSION,
      publicKey: STEALTH_PUBLIC,
      resolverOperator: OPERATOR,
    }),
    resolverOperators: () => [RESOLVER_PUBLIC, "0x01", "https://resolver.test", DAI_TABLE],
    implementationFor: (address) => {
      if (address.toLowerCase() === factory && read === "hangs") return new Promise(() => {})
      if (address.toLowerCase() === factory) throw RPC_DOWN
      return address.toLowerCase() === SUSDS_FACTORY ? SUSDS_IMPLEMENTATION : DAI_IMPLEMENTATION
    },
  }
  return {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) =>
      answers[functionName]!(address),
  } as unknown as PublicClient
}

const read = (publicClient: PublicClient) =>
  readResolverDeployments({
    publicClient,
    sources,
    recoveryAccount: RECOVERY_ACCOUNT,
    recipient: RECIPIENT,
    stealthPublicKey: STEALTH_PUBLIC,
  })

describe("readResolverDeployments", () => {
  it.each(["fails", "hangs"] as const)(
    "ignores an implementation read that %s on a set the resolver does not route through",
    async (mode) => {
      const deployments = await read(l1(SUSDS_FACTORY, mode))
      expect(deployments.map((d) => [d.forwardingTable, d.implementation])).toEqual([
        [DAI_TABLE, DAI_IMPLEMENTATION],
      ])
    },
  )

  it("fails when the implementation read of the routed set fails", async () => {
    await expect(read(l1(DAI_FACTORY))).rejects.toBe(RPC_DOWN)
  })
})
