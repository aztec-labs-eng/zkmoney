import { describe, expect, it } from "vitest"
import { SETTLED_BLOCKS } from "@obsidion/sdk/donation"
import type { Address } from "viem"
import { cardSource, type CardL1 } from "../../src/xcard/cardSource"

const NODE = "https://node.example"
const MANIFEST = "https://manifest.example/mainnet.json"
const GIT_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458" as Address
const TOKEN = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const PLAIN = "0x55021D52991974d60cdee55CB009C1b9d36c515A" as Address
const DEPLOYED = 1_000n
const LINK = { recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866", title: "SEAL" } as const

const F32 = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

const PROFILE = {
  profileId: "mainnet-v6",
  network: "mainnet",
  publishedAt: "2026-08-11T00:00:00.000Z",
  shared: { l1ChainId: 1, xmtpEnv: "production", rollupVersion: "2934756905" },
  current: "0.0.1",
  versions: {
    "0.0.1": {
      schemaVersion: "1",
      gitSha: "a".repeat(40),
      deployedAt: "2026-08-11T00:00:00.000Z",
      nodeUrl: NODE,
      l1RpcUrl: "https://l1.example",
      accountServiceUrl: "https://account.example",
      zkmoneyApiUrl: "https://api.example",
      paylinkDomain: "https://paylink.example",
      oxide: { manifestUrl: MANIFEST, portal: PORTAL, expectedGitSha: GIT_SHA },
      contracts: {
        adminAccount: { address: F32(1), classId: F32(101) },
        obsidionAccountAlpha: { classId: F32(102) },
        oidcKeyRegistry: { address: F32(3), classId: F32(103) },
        sponsorFPC: { address: F32(4), classId: F32(104) },
      },
      vkeys: { zkJwtVkeyHash: F32(200) },
    },
  },
}

const OXIDE_MANIFEST = {
  schemaVersion: "4",
  deployments: [
    {
      schemaVersion: "1",
      label: "v1",
      gitSha: GIT_SHA,
      deployedAt: "2026-07-13T20:24:20.754Z",
      updatedAt: "2026-07-13T20:24:20.754Z",
      deployedAtBlock: String(DEPLOYED),
      portal: PORTAL,
      token: TOKEN,
      nameRegistry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
      accountFactory: "0x00000000000000000000000000000000000000a2",
      entryPoint: "0x00000000000000000000000000000000000000e7",
      ensDomain: "oxide.eth",
      resolverGatewayUrl: "https://resolver.example/{sender}/{data}.json",
      plainWithdrawalExecutor: PLAIN,
      l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
      l2Broadcaster: "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
      enclaveUrl: "https://enclave.example/rpc",
      rollupVersion: "2934756905",
      chainId: "1",
    },
  ],
}

const PROFILE_URL = "https://cdn.example/profiles/v6/current.json"

/** The profile and its manifest, and the features document beside them when one is given. */
const fakeFetch = (features?: object) =>
  (async (input: string | URL) => {
    const url = String(input)
    if (url === PROFILE_URL) return Response.json(PROFILE)
    if (url === MANIFEST) return Response.json(OXIDE_MANIFEST)
    if (features && url === "https://cdn.example/features/v6/current.json")
      return Response.json({
        schemaVersion: "1",
        profileId: PROFILE.profileId,
        network: PROFILE.network,
        features,
      })
    return new Response("", { status: 403 })
  }) as typeof globalThis.fetch

/** An L1 at `head` with one $5 donation in each block of `donations`, recording each Transfer range. */
function fakeL1(state: { head: bigint; donations: bigint[] }) {
  const ranges: [bigint, bigint][] = []
  const l1 = {
    getBlockNumber: async () => state.head,
    readContract: async () => 6,
    getLogs: async (filter: { event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
      const inRange = state.donations.filter((b) => b >= filter.fromBlock && b <= filter.toBlock)
      if (filter.event.name === "Transfer") {
        ranges.push([filter.fromBlock, filter.toBlock])
        return inRange.map((block) => ({
          transactionHash: `0x${block.toString(16)}`,
          blockNumber: block,
          logIndex: 0,
          args: { from: PLAIN, to: LINK.recipient, value: 5n * 10n ** 18n },
        }))
      }
      return inRange.map((block) => ({
        transactionHash: `0x${block.toString(16)}`,
        blockNumber: block,
        logIndex: 1,
        args: { flow: 0, executor: PLAIN },
      }))
    },
  } as unknown as CardL1
  return { l1, ranges }
}

describe("the card's source", () => {
  it("without a features document, reads a minute apart in 10,000-block spans on the network's gateway", async () => {
    const gateway = fakeL1({ head: DEPLOYED + 25_000n + SETTLED_BLOCKS, donations: [] })
    const rpcs: string[] = []
    const source = await cardSource(LINK, PROFILE_URL, {
      fetch: fakeFetch(),
      l1: (url) => (rpcs.push(url), gateway.l1),
    })
    expect(source.decimals).toBe(6)
    expect(source.refreshMs).toBe(60_000)
    await source.total()
    expect(gateway.ranges).toHaveLength(3)
    expect(rpcs).toEqual(["https://mainnet.gateway.tenderly.co"])
  })

  it("takes its refresh, log RPC and span from the tier's features document", async () => {
    const gateway = fakeL1({ head: DEPLOYED + 25_000n + SETTLED_BLOCKS, donations: [] })
    const rpcs: string[] = []
    const donationCard = {
      refreshSeconds: 120,
      logRpcUrl: "https://logs.example",
      logWindowBlocks: 50_000,
    }
    const source = await cardSource(LINK, PROFILE_URL, {
      fetch: fakeFetch({ donationCard }),
      l1: (url) => (rpcs.push(url), gateway.l1),
    })
    expect(source.refreshMs).toBe(120_000)
    await source.total()
    expect(gateway.ranges).toHaveLength(1)
    expect(rpcs).toEqual(["https://logs.example"])
  })
})
