/**
 * Boots the plugin on zk.money's mainnet profile through a Kohaku host whose only door out is its
 * own fetch, with a fresh software passkey, and measures the PXE store on Kohaku storage. Run with
 * `pnpm test:live`; `AZTEC_NODE_API_KEY` and `ETH_RPC_URL` are read when set.
 */
import { MnemonicKeystore, UnsupportedAssetError, type Host } from "@kohaku-eth/plugins"
import { viem } from "@kohaku-eth/provider/viem"
import { createPublicClient, http } from "viem"
import { mainnet } from "viem/chains"
import { describe, expect, it } from "vitest"
import { claimFpcSponsorship, createZkMoneyPlugin, passkeyAccount } from "../src"
import { MeteredStorage, softwarePasskey, urlOf } from "../test/support"

const PROFILE = process.env.ZKMONEY_PROFILE_URL ?? "https://cdn.zk.money/profiles/v6/current.json"
const RPC = process.env.ETH_RPC_URL ?? "https://ethereum-rpc.publicnode.com"

/** Mainnet tokens a user might shield. */
const CANDIDATES = {
  DAI: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  USDS: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
  sUSDS: "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD",
  steakUSDC: "0xBEEF088055857739C12CD3765F20b7679Def0f51",
  USDC: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  USDT: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  WETH: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
} as const

const hostOf = (input: string) => {
  try {
    return new URL(input).host
  } catch {
    return input.slice(0, 40)
  }
}

/** Characters each store container holds in `storage`, largest first. */
function containerChars(storage: MeteredStorage) {
  const headKey = [...storage.data.keys()].find((key) => key.endsWith("/head"))!
  const namespace = headKey.slice(0, -"/head".length)
  const head = JSON.parse(storage.data.get(headKey)!)
  const chars: Record<string, number> = {}
  const add = (name: string, n: number) => (chars[name] = (chars[name] ?? 0) + n)
  if (head.chunks > 0) {
    const text = Array.from({ length: head.chunks }, (_, i) =>
      storage.data.get(`${namespace}/snap/${head.gen}/${i}`),
    ).join("")
    for (const [name, entries] of Object.entries(JSON.parse(text)))
      add(name, JSON.stringify(entries).length)
  }
  for (let seq = head.from; seq < head.next; seq++) {
    for (const op of JSON.parse(storage.data.get(`${namespace}/log/${seq}`)!)) {
      if (op[0] === "set" || op[0] === "many") add(op[1], JSON.stringify(op).length)
    }
  }
  return Object.fromEntries(
    Object.entries(chars)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8),
  )
}

function tally(urls: string[]) {
  const counts: Record<string, number> = {}
  for (const url of urls) counts[hostOf(url)] = (counts[hostOf(url)] ?? 0) + 1
  return counts
}

describe("zk.money Kohaku plugin on mainnet", () => {
  it("boots, syncs and reads a balance with every request through the host", async () => {
    const realFetch = globalThis.fetch
    const hostCalls: string[] = []
    const leaks: string[] = []
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      leaks.push(urlOf(input))
      return realFetch(input, init)
    }) as typeof fetch
    const storage = new MeteredStorage()
    const host: Host = {
      network: {
        fetch: (input, init) => {
          hostCalls.push(urlOf(input))
          return realFetch(input, init)
        },
      },
      storage,
      keystore: MnemonicKeystore.random(),
      provider: viem(
        createPublicClient({
          chain: mainnet,
          transport: http(RPC, { fetchFn: realFetch }),
        }) as never,
      ),
    }
    const key = softwarePasskey()
    const params = {
      profileUrl: PROFILE,
      nodeApiKey: process.env.AZTEC_NODE_API_KEY,
      account: passkeyAccount(key.prompt, key.passkey),
      sponsorship: claimFpcSponsorship(),
    }
    try {
      let t = performance.now()
      const plugin = await createZkMoneyPlugin(host, params)
      const id = await plugin.instanceId()
      const bootMs = performance.now() - t

      t = performance.now()
      const cold = await plugin.balance(undefined)
      const coldMs = performance.now() - t

      t = performance.now()
      await plugin.balance(undefined)
      const warmMs = performance.now() - t
      await plugin.flush()
      const afterCold = {
        writes: storage.writes,
        charsWritten: storage.charsWritten,
        held: storage.held(),
        largestContainers: containerChars(storage),
      }

      // A name nobody holds: each accepted asset reaches the resolver, which refuses it.
      const shield: Record<string, string> = {}
      for (const [symbol, contract] of Object.entries(CANDIDATES)) {
        try {
          await plugin.prepareShield(
            { asset: { __type: "erc20", contract }, amount: 10n ** 6n },
            "kohaku-spike-unheld-name",
          )
          shield[symbol] = "resolved"
        } catch (e) {
          shield[symbol] =
            e instanceof UnsupportedAssetError
              ? "unsupported"
              : `accepted, resolver refused: ${(e as Error).name}`
        }
      }

      t = performance.now()
      const reopened = await createZkMoneyPlugin(host, params)
      expect(await reopened.instanceId()).toBe(id)
      const reopenMs = performance.now() - t
      t = performance.now()
      const again = await reopened.balance(undefined)
      const reopenSyncMs = performance.now() - t
      await reopened.flush()

      const report = {
        account: id,
        balances: cold.map((b) => ({ asset: b.asset, amount: b.amount.toString() })),
        bootMs: Math.round(bootMs),
        coldBalanceMs: Math.round(coldMs),
        warmBalanceMs: Math.round(warmMs),
        reopenMs: Math.round(reopenMs),
        reopenBalanceMs: Math.round(reopenSyncMs),
        storage: { ...afterCold, heldAfterReopen: storage.held(), keys: storage.data.size },
        shield,
        passkeyPrompts: key.requests.length,
        hostCalls: tally(hostCalls),
        leaks: tally(leaks),
      }
      console.log(`KOHAKU_LIVE_REPORT ${JSON.stringify(report)}`)
      expect(again.map((b) => b.amount)).toEqual(cold.map((b) => b.amount))
      expect(leaks).toEqual([])
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
