// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Address, PublicClient } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveSharedSecretCommitment } from "@obsidion/l1-contracts/resolver_shared_secret.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  readResolverDeployments,
  type ResolverDeployment,
  type ResolverDeploymentSource,
} from "../../src/oxide/resolverPayments"

// The chain reads run for real against an L1 client fake that answers the registry's and the
// factories' getters.

const DAI_PORTAL = "0xda10000000000000000000000000000000000001"
const SUSDS_PORTAL = "0x5005000000000000000000000000000000000002"
const DAI_TABLE = "0xda20000000000000000000000000000000000003"
const SUSDS_TABLE = "0x5006000000000000000000000000000000000004"
const DAI_FACTORY = "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"
const SUSDS_FACTORY = "0x4a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b"
const DAI_IMPLEMENTATION = "0x39dd57b9f2b16e5c9e9e35e18b73c8a2a5d1f7c4"
const SUSDS_IMPLEMENTATION = "0x6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"
const EARLIER_FACTORY = "0x5e7100000000000000000000000000000000000a"
const EARLIER_TABLE = "0x5e7200000000000000000000000000000000000b"
const EARLIER_IMPLEMENTATION = "0x5e7300000000000000000000000000000000000c"
const OUTSIDE_TABLE = "0x5e7400000000000000000000000000000000000d"
const REPOINTED = "0x5e7500000000000000000000000000000000000e"
const ACCOUNT_FACTORY = "0x8b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c"
const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const OTHER_REGISTRY = "0x7777777777777777777777777777777777777777"
const OTHER_FACTORY = "0x0f00000000000000000000000000000000000001"
const OPERATOR = "0x0e00000000000000000000000000000000000003"
const RECOVERY_ACCOUNT = "0x4444444444444444444444444444444444444444" as Address
const RECIPIENT = AztecAddress.fromStringUnsafe(
  "0x0aa1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f",
)
const ROLLUP_VERSION = 4127419662n
const RPC_DOWN = new Error("rpc down")

const SHARED_SECRET = new Fr(0x1f2e3d4c5b6a79881726354453627180918273645546372819a0b1c2d3e4f5an)
const SHARED_SECRET_COMMITMENT = (
  await deriveSharedSecretCommitment(SHARED_SECRET, RECOVERY_ACCOUNT)
).toString()

const daiTuple = {
  portal: DAI_PORTAL,
  sipaFactory: DAI_FACTORY,
  forwardingTable: DAI_TABLE,
  accountFactory: ACCOUNT_FACTORY,
  accountMetadataRegistry: REGISTRY,
} as unknown as OxideEnvTuple
const susdsTuple = {
  ...daiTuple,
  portal: SUSDS_PORTAL,
  sipaFactory: SUSDS_FACTORY,
  forwardingTable: SUSDS_TABLE,
} as unknown as OxideEnvTuple
const DAI = { address: DAI_PORTAL, symbol: "DAI", decimals: 18 } as const
const sources: ResolverDeploymentSource[] = [
  { tuple: daiTuple, tokens: [DAI] },
  { tuple: susdsTuple, tokens: [DAI] },
]

/** The DAI deployment after an in-place upgrade replaced its SIPA set, with the earlier set listed. */
const upgraded = (earlier: { depositSIPAImplementation?: string } = {}): OxideEnvTuple =>
  ({
    ...daiTuple,
    depositSIPAImplementation: DAI_IMPLEMENTATION,
    priorSipaGenerations: [
      { sipaFactory: EARLIER_FACTORY, forwardingTable: EARLIER_TABLE, ...earlier },
    ],
  } as unknown as OxideEnvTuple)

/**
 * An L1 client whose account record in `REGISTRY` names an operator on `table`; `OTHER_REGISTRY`
 * holds no record. The implementation read of `failing` fails, or never answers, and `pointers`
 * re-points a factory.
 */
function l1({
  table = DAI_TABLE,
  failing,
  read = "fails",
  pointers = {},
}: {
  table?: string
  failing?: string
  read?: "fails" | "hangs"
  pointers?: Record<string, string>
} = {}): PublicClient {
  const implementations: Record<string, string> = {
    [DAI_FACTORY]: DAI_IMPLEMENTATION,
    [SUSDS_FACTORY]: SUSDS_IMPLEMENTATION,
    [EARLIER_FACTORY]: EARLIER_IMPLEMENTATION,
    [OTHER_FACTORY]: SUSDS_IMPLEMENTATION,
    ...pointers,
  }
  const answers: Record<string, (address: string) => unknown> = {
    hasUserRecord: (registry) => registry.toLowerCase() !== OTHER_REGISTRY,
    getUserRecord: () => ({
      l2Address: RECIPIENT.toString(),
      rollupVersion: ROLLUP_VERSION,
      sharedSecretCommitment: SHARED_SECRET_COMMITMENT,
      resolverOperator: OPERATOR,
    }),
    resolverOperators: () => [`0x${"ab".repeat(32)}`, "0x01", "https://resolver.test", table],
    implementationFor: (address) => {
      if (address.toLowerCase() === failing && read === "hangs") return new Promise(() => {})
      if (address.toLowerCase() === failing) throw RPC_DOWN
      return implementations[address.toLowerCase()]
    },
  }
  return {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) =>
      answers[functionName]!(address),
  } as unknown as PublicClient
}

const read = (publicClient: PublicClient, from: ResolverDeploymentSource[] = sources) =>
  readResolverDeployments({
    publicClient,
    sources: from,
    recoveryAccount: RECOVERY_ACCOUNT,
    recipient: RECIPIENT,
    resolverSharedSecret: () => SHARED_SECRET,
  })

/** Each deployment served, as its factory, table and implementation. */
const served = (deployments: ResolverDeployment[]) =>
  deployments.map((d) => [d.sipaFactory, d.forwardingTable, d.implementation])

describe("readResolverDeployments", () => {
  it.each(["fails", "hangs"] as const)(
    "ignores an implementation read that %s on a deployment the resolver does not route through",
    async (mode) => {
      const deployments = await read(l1({ failing: SUSDS_FACTORY, read: mode }))
      expect(deployments.map((d) => [d.forwardingTable, d.implementation])).toEqual([
        [DAI_TABLE, DAI_IMPLEMENTATION],
      ])
    },
  )

  it("fails when the implementation read of the set the operator's table names fails", async () => {
    await expect(read(l1({ failing: DAI_FACTORY }))).rejects.toBe(RPC_DOWN)
  })

  describe("after the deployment replaced its SIPA set in place", () => {
    const current = [DAI_FACTORY, DAI_TABLE, DAI_IMPLEMENTATION]
    const earlier = [EARLIER_FACTORY, EARLIER_TABLE, EARLIER_IMPLEMENTATION]

    it.each([
      ["the operator record moved to the current set's table", DAI_TABLE],
      [
        "the manifest moved first and the operator record still names the earlier table",
        EARLIER_TABLE,
      ],
    ])("serves every set the manifest lists when %s", async (_, table) => {
      expect(served(await read(l1({ table }), [{ tuple: upgraded(), tokens: [DAI] }]))).toEqual([
        current,
        earlier,
      ])
    })

    it("serves every set of the registry's deployments when the operator record moved first, to a table the manifest does not list yet", async () => {
      const other = {
        ...susdsTuple,
        sipaFactory: OTHER_FACTORY,
        accountMetadataRegistry: OTHER_REGISTRY,
      } as OxideEnvTuple
      const from = [
        { tuple: upgraded(), tokens: [DAI] },
        { tuple: susdsTuple, tokens: [DAI] },
        { tuple: other, tokens: [DAI] },
      ] as ResolverDeploymentSource[]

      expect(served(await read(l1({ table: OUTSIDE_TABLE }), from))).toEqual([
        current,
        earlier,
        [SUSDS_FACTORY, SUSDS_TABLE, SUSDS_IMPLEMENTATION],
      ])
    })

    it.each([
      ["serves it on its pinned implementation", EARLIER_IMPLEMENTATION, [current, earlier]],
      ["skips it when the manifest pins none", undefined, [current]],
    ])(
      "keeps the current set when the implementation read of an earlier set fails, and %s",
      async (_, pinned, expected) => {
        const tuple = upgraded({ depositSIPAImplementation: pinned })
        const client = l1({ failing: EARLIER_FACTORY })

        expect(served(await read(client, [{ tuple, tokens: [DAI] }]))).toEqual(expected)
      },
    )

    it("fails when the implementation read of the earlier set the operator's table names fails", async () => {
      const client = l1({ table: EARLIER_TABLE, failing: EARLIER_FACTORY })

      await expect(read(client, [{ tuple: upgraded(), tokens: [DAI] }])).rejects.toBe(RPC_DOWN)
    })
  })

  it("serves the implementation the manifest pins beside the one the factory re-points to", async () => {
    const pinned = { ...daiTuple, depositSIPAImplementation: DAI_IMPLEMENTATION } as OxideEnvTuple
    const client = l1({ pointers: { [DAI_FACTORY]: REPOINTED } })

    expect(served(await read(client, [{ tuple: pinned, tokens: [DAI] }]))).toEqual([
      [DAI_FACTORY, DAI_TABLE, REPOINTED],
      [DAI_FACTORY, DAI_TABLE, DAI_IMPLEMENTATION],
    ])
  })
})
