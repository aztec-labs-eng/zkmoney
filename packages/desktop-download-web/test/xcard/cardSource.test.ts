import { describe, expect, it } from "vitest"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk/donation"
import type { Address } from "viem"
import { profileUrl } from "../../src/xcard/cardConfig"
import { cardSource, SETTLED_BLOCKS, type CardL1, type Donation } from "../../src/xcard/cardSource"

const CODE = encodeLinkFragment(LinkKind.Donation, Uint8Array.from({ length: 16 }, (_, i) => i + 1))
const NODE = "https://node.example"
const MANIFEST = "https://manifest.example/mainnet.json"
const GIT_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458" as Address
const TOKEN = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address
const PLAIN = "0x55021D52991974d60cdee55CB009C1b9d36c515A" as Address
const DEPLOYED = 1_000n
const DONATION: Donation = {
  link: { recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866", title: "SEAL" },
  decimals: 18,
}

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

/** The profile, the manifest and an Aztec node that holds no log, counting the node's lookups. */
function fakeFetch() {
  const calls = { node: 0 }
  const fetch = (async (input: string | URL) => {
    const url = String(input)
    if (url === profileUrl({})) return Response.json(PROFILE)
    if (url === MANIFEST) return Response.json(OXIDE_MANIFEST)
    if (url === NODE) {
      calls.node++
      return Response.json({ jsonrpc: "2.0", id: 1, result: [[]] })
    }
    return new Response("", { status: 404 })
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

/** An L1 at `head` with one $5 donation in each block of `donations`, recording each Transfer range. */
function fakeL1(state: { head: bigint; donations: bigint[]; failing?: boolean }) {
  const ranges: [bigint, bigint][] = []
  const l1 = {
    getBlockNumber: async () => state.head,
    readContract: async () => 6,
    getLogs: async (filter: { event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
      if (state.failing) throw new Error("rpc down")
      const inRange = state.donations.filter((b) => b >= filter.fromBlock && b <= filter.toBlock)
      if (filter.event.name === "Transfer") {
        ranges.push([filter.fromBlock, filter.toBlock])
        return inRange.map((block) => ({
          transactionHash: `0x${block.toString(16)}`,
          blockNumber: block,
          logIndex: 0,
          args: { from: PLAIN, to: DONATION.link.recipient, value: 5n * 10n ** 18n },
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
  it("reads only settled blocks, each once, from the deployment's first block on", async () => {
    const state = { head: 2_000n, donations: [1_500n, 1_995n, 2_050n] }
    const { l1, ranges } = fakeL1(state)
    const source = await cardSource({}, CODE, { fetch: fakeFetch().fetch, l1 })
    expect(await source.total(DONATION)).toEqual({ total: 5n * 10n ** 18n, count: 1 })
    expect(ranges).toEqual([[DEPLOYED, 2_000n - SETTLED_BLOCKS]])
    state.head = 2_100n
    expect(await source.total(DONATION)).toEqual({ total: 15n * 10n ** 18n, count: 3 })
    expect(ranges.at(-1)).toEqual([2_000n - SETTLED_BLOCKS + 1n, 2_100n - SETTLED_BLOCKS])
  })

  it("reads nothing while no new block has settled", async () => {
    const state = { head: DEPLOYED + SETTLED_BLOCKS - 1n, donations: [] }
    const { l1, ranges } = fakeL1(state)
    const source = await cardSource({}, CODE, { fetch: fakeFetch().fetch, l1 })
    expect(await source.total(DONATION)).toEqual({ total: 0n, count: 0 })
    expect(ranges).toEqual([])
  })

  it("keeps its place when a read fails, and reads the same blocks next time", async () => {
    const state = { head: 2_000n, donations: [1_500n], failing: true }
    const { l1, ranges } = fakeL1(state)
    const source = await cardSource({}, CODE, { fetch: fakeFetch().fetch, l1 })
    await expect(source.total(DONATION)).rejects.toThrow("rpc down")
    state.failing = false
    expect(await source.total(DONATION)).toEqual({ total: 5n * 10n ** 18n, count: 1 })
    expect(ranges).toEqual([[DEPLOYED, 2_000n - SETTLED_BLOCKS]])
  })

  it("reuses the lookup it started while the manifest loaded, then looks up again", async () => {
    const { fetch, calls } = fakeFetch()
    const source = await cardSource({}, CODE, { fetch, l1: fakeL1({ head: 0n, donations: [] }).l1 })
    expect(calls.node).toBe(1)
    expect(await source.donation()).toBeUndefined()
    expect(calls.node).toBe(1)
    expect(await source.donation()).toBeUndefined()
    expect(calls.node).toBe(2)
  })

  it("spans a million blocks per read on the default gateway, and the SDK's window elsewhere", async () => {
    const head = DEPLOYED + 2_500_000n + SETTLED_BLOCKS
    const gateway = fakeL1({ head, donations: [] })
    await (await cardSource({}, CODE, { fetch: fakeFetch().fetch, l1: gateway.l1 })).total(DONATION)
    expect(gateway.ranges).toHaveLength(3)
    const other = fakeL1({ head: DEPLOYED + 25_000n + SETTLED_BLOCKS, donations: [] })
    const env = { VITE_XCARD_L1_RPC_URL: "https://rpc.example" }
    await (await cardSource(env, CODE, { fetch: fakeFetch().fetch, l1: other.l1 })).total(DONATION)
    expect(other.ranges).toHaveLength(3)
  })

  it("reads nothing for a code that is no donation link", async () => {
    const { fetch, calls } = fakeFetch()
    const source = await cardSource({}, "not-a-link", { fetch })
    expect(await source.donation()).toBeUndefined()
    expect(calls.node).toBe(0)
  })
})
