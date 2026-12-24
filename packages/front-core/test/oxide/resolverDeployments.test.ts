import { afterEach, describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeFunctionResult,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { secp256k1 } from "@noble/curves/secp256k1"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AccountMetadataRegistryAbi } from "@obsidion/l1-contracts/artifacts.js"
import { IntentSIPAFactoryAbi } from "@obsidion/l1-contracts/intent_sipa.js"
import { memoryStore, queries } from "../../src/engine"
import {
  resolverDeployments,
  type SipaKeys,
  type SipaRailPage,
} from "../../src/engine/deposits/sipaRail"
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
 * holds no record, and `REGISTRY` none until `registered`. The implementation read of `failing`
 * fails, or never answers, and `pointers` re-points a factory.
 */
function l1({
  table = DAI_TABLE,
  failing,
  read = "fails",
  pointers = {},
  registered = () => true,
}: {
  table?: string
  failing?: string
  read?: "fails" | "hangs"
  pointers?: Record<string, string>
  registered?: () => boolean
} = {}): PublicClient {
  const implementations: Record<string, string> = {
    [DAI_FACTORY]: DAI_IMPLEMENTATION,
    [SUSDS_FACTORY]: SUSDS_IMPLEMENTATION,
    [EARLIER_FACTORY]: EARLIER_IMPLEMENTATION,
    [OTHER_FACTORY]: SUSDS_IMPLEMENTATION,
    ...pointers,
  }
  const answers: Record<string, (address: string) => unknown> = {
    hasUserRecord: (registry) => registered() && registry.toLowerCase() !== OTHER_REGISTRY,
    getUserRecord: () => ({
      l2Address: RECIPIENT.toString(),
      rollupVersion: ROLLUP_VERSION,
      publicKey: STEALTH_PUBLIC,
      resolverOperator: OPERATOR,
    }),
    resolverOperators: () => [
      RESOLVER_PUBLIC,
      RECIPIENT.toString(),
      "https://resolver.test",
      table,
    ],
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
    stealthPublicKey: STEALTH_PUBLIC,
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

describe("resolverDeployments", () => {
  const abi = [...AccountMetadataRegistryAbi, ...IntentSIPAFactoryAbi]

  /** Answers the page's L1 endpoint with `client`'s contract reads. */
  function serveL1(client: PublicClient) {
    const answer = async ({ id, params }: { id: number; params: [{ to: Address; data: Hex }] }) => {
      const [{ to, data }] = params
      const { functionName } = decodeFunctionData({ abi, data })
      const result = await client.readContract({ address: to, functionName } as never)
      const encoded = encodeFunctionResult({ abi, functionName, result } as never)
      return { jsonrpc: "2.0", id, result: encoded }
    }
    const requests = vi.fn(async (_: string, { body }: { body: string }) =>
      Response.json(await Promise.all(JSON.parse(body).map(answer))),
    )
    vi.stubGlobal("fetch", requests)
    return requests
  }

  const page = {
    config: { l1ChainId: 31337, l1RpcUrl: "http://l1.test" },
    chain: {
      oxideTuple: { read: async () => ({ ...daiTuple, token: DAI_PORTAL }) },
      deploymentTable: { read: async () => ({ rows: [] }) },
      tokenMetadata: () => ({ read: async () => ({ symbol: "DAI", decimals: 18 }) }),
    },
  } as unknown as SipaRailPage
  const keys = {
    recipient: RECIPIENT,
    recoveryAccount: RECOVERY_ACCOUNT,
    stealthKey: { publicKey: STEALTH_PUBLIC },
    toString: () => RECIPIENT.toString(),
  } as unknown as SipaKeys

  afterEach(() => void vi.unstubAllGlobals())

  it("finds the deployment at the first read after the registration lands, then serves it again", async () => {
    let registered = false
    const requests = serveL1(l1({ registered: () => registered }))
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
    })
    const deployments = resolverDeployments(query, page)(keys)

    expect(await deployments.read()).toEqual([])
    registered = true
    const [found] = await deployments.read()
    expect(found).toMatchObject({ portal: DAI_PORTAL, resolverPublicKey: RESOLVER_PUBLIC })
    requests.mockClear()
    expect(await deployments.read()).toEqual([found])
    expect(requests).not.toHaveBeenCalled()
  })
})
