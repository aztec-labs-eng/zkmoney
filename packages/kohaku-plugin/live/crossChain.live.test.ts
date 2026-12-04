/**
 * Prices the plugin's cross-chain routes on zk.money's mainnet profile without moving money: an
 * Across deposit from Base into a deposit address on Ethereum, and a burn into an Across escrow
 * that lands USDC on Arbitrum. Every request goes through a host fetch that records it, and a
 * global-fetch trap records what goes around it. Run with `pnpm test:live live/crossChain.live.test.ts`;
 * `ETH_RPC_URL` is read when set.
 */
import { viem } from "@kohaku-eth/provider/viem"
import {
  featuresUrl,
  fetchConfigProfile,
  fetchFeaturesDocument,
  resolveVersion,
} from "@obsidion/config-client"
import { loadOxideDeployment } from "@obsidion/core/oxide"
import { readDeploymentTable } from "@obsidion/sdk"
import { sipaRows } from "@obsidion/front-core/headless"
import { createPublicClient, erc20Abi, formatUnits, http, parseUnits } from "viem"
import { mainnet } from "viem/chains"
import { describe, expect, it } from "vitest"
import { bridgeIn, quoteBridgeOut } from "../src/crossChain"
import { hostL1Client } from "../src/network"
import { urlOf } from "../test/support"

const PROFILE = process.env.ZKMONEY_PROFILE_URL ?? "https://cdn.zk.money/profiles/v6/current.json"
const RPC = process.env.ETH_RPC_URL ?? "https://ethereum-rpc.publicnode.com"
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831"
/** Any address: nothing is sent, and Across only needs a depositor and a recipient to quote. */
const DEPOSITOR = "0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e"
const RECIPIENT = "0x5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f"

describe("cross-chain routes on mainnet", () => {
  it(
    "prices a bridge-in from Base and a bridge-out to Arbitrum",
    async () => {
      const realFetch = globalThis.fetch
      const through: string[] = []
      const around: string[] = []
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        around.push(new URL(urlOf(input)).host)
        return realFetch(input, init)
      }) as typeof fetch
      const network = {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          through.push(new URL(urlOf(input)).host)
          return realFetch(input, init)
        },
      }
      try {
        const fetchImpl = network.fetch as typeof fetch
        const profile = await fetchConfigProfile(PROFILE, { fetchImpl })
        const { version } = resolveVersion(profile)
        const provider = viem(
          createPublicClient({
            chain: mainnet,
            transport: http(RPC, { fetchFn: realFetch }),
          }) as never,
        )
        const l1 = hostL1Client(provider, network, mainnet)
        const { deployment, pinned } = await loadOxideDeployment({
          manifestUrl: version.oxide.manifestUrl,
          portal: version.oxide.portal,
          expectedGitSha: version.oxide.expectedGitSha,
          network: profile.network as never,
          fetchImpl,
        })
        const served = await fetchFeaturesDocument(featuresUrl(PROFILE), {
          fetchImpl,
          expected: { profileId: profile.profileId, network: profile.network },
        })
        const across = served.features.across
        if (!across) throw new Error("the profile's features document has no Across feature")
        const rows = await sipaRows(
          await readDeploymentTable(l1, deployment),
          1,
          async (token) => ({
            symbol: await l1.readContract({
              address: token,
              abi: erc20Abi,
              functionName: "symbol",
            }),
            decimals: await l1.readContract({
              address: token,
              abi: erc20Abi,
              functionName: "decimals",
            }),
          }),
        )

        const route = bridgeIn(
          { across, network, l1, l1ChainId: 1, rows },
          {
            __type: "erc20",
            contract: BASE_USDC,
            chainId: 8453,
          },
        )
        const quoteIn = await route.quote(parseUnits("50", 6), DEPOSITOR, RECIPIENT)

        const out = await quoteBridgeOut(
          { network, l1, across, deployment, tuple: pinned.tuple },
          { __type: "erc20", contract: ARBITRUM_USDC, chainId: 42161 },
          parseUnits("100", 18),
        )

        const report = {
          bridgeIn: {
            from: "50 USDC on Base",
            landsOnRow: route.row.token.symbol,
            outputAmount: formatUnits(quoteIn.outputAmount, 6),
            fee: formatUnits(quoteIn.fee, 6),
            fillSeconds: quoteIn.fillSeconds,
            txs: quoteIn.txs.map((t) => ({
              chainId: t.chainId,
              to: t.to,
              selector: t.data.slice(0, 10),
            })),
          },
          bridgeOut: {
            burn: "100 DAI",
            to: `${out.token} on Arbitrum`,
            minReceived: formatUnits(out.minReceived, 6),
            acrossFee: formatUnits(out.acrossFee, 6),
            withdrawalFee: formatUnits(out.executor.fee, 18),
            relayerTip: formatUnits(out.tip.relayerTip, 18),
            escrowFactory: out.factory,
          },
          through: through.reduce<Record<string, number>>(
            (n, h) => ({ ...n, [h]: (n[h] ?? 0) + 1 }),
            {},
          ),
          around: around.reduce<Record<string, number>>(
            (n, h) => ({ ...n, [h]: (n[h] ?? 0) + 1 }),
            {},
          ),
        }
        console.log(`KOHAKU_CROSS_CHAIN_REPORT ${JSON.stringify(report)}`)
        expect(quoteIn.txs.at(-1)!.chainId).toBe(8453)
        expect(out.minReceived).toBeGreaterThan(0n)
        expect(report.around).toEqual({})
      } finally {
        globalThis.fetch = realFetch
      }
    },
    10 * 60_000,
  )
})
