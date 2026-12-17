import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import { createPublicClient, erc20Abi, erc4626Abi, http, type PublicClient } from "viem"
import { tierApex } from "../../tier"

/** A rate of `RATE_SCALE` is 100% a year. */
export const RATE_SCALE = 10n ** 18n
const WINDOW_BLOCKS = 50_573n
const WINDOWS_PER_YEAR = 52
const RATE_TIMEOUT_MS = 2_500

export type SavingsRate = {
  rate: bigint
  vault: string
  block: bigint
  previousBlock: bigint
}

type L1 = Pick<PublicClient, "getBlockNumber" | "readContract">

/** The yearly rate of a share price that grew from `then` to `now` over one 50,573-block window. */
export function yearlyRate(now: bigint, then: bigint): bigint {
  const growth = (now * RATE_SCALE) / then
  let year = RATE_SCALE
  for (let i = 0; i < WINDOWS_PER_YEAR; i++) year = (year * growth) / RATE_SCALE
  return year - RATE_SCALE
}

/** One live yearly rate, in `RATE_SCALE` units, for a vault. */
export async function vaultYearlyRate(
  l1: L1,
  vault: `0x${string}`,
): Promise<SavingsRate | undefined> {
  const block = await l1.getBlockNumber({ cacheTime: 0 })
  if (block <= WINDOW_BLOCKS) return undefined
  const unit = await l1.readContract({ address: vault, abi: erc20Abi, functionName: "decimals" })
  const share = 10n ** BigInt(unit)
  const [now, then] = await Promise.all([
    l1.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [share],
    }),
    l1.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [share],
      blockNumber: block - WINDOW_BLOCKS,
    }),
  ])
  if (now === 0n || then === 0n) return undefined
  return { rate: yearlyRate(now, then), vault, block, previousBlock: block - WINDOW_BLOCKS }
}

/**
 * The highest live rate the profile's listed Savings vaults offer, read on load. The browser gets
 * only the public profile, manifest and L1 RPC; an unreadable or young vault is skipped.
 */
export async function readSavingsRate(
  hostname: string,
  deps: {
    fetchImpl?: typeof fetch
    l1?: (url: string) => L1
    timeoutMs?: number
  } = {},
): Promise<SavingsRate | undefined> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? RATE_TIMEOUT_MS
  const apex = tierApex(hostname)
  const profileUrl = `https://cdn.${apex}/profiles/v6/current.json`
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    timeoutMs,
  })
  const { version } = resolveVersion(profile)
  // A profile names the portal; the manifest entry at that portal carries the ERC-4626 share
  // token the wallet actually holds. Resolve both before trying the chain reads.
  const vaults = await Promise.all(
    (version.portals?.savings ?? []).map(async ({ portal }) => {
      try {
        const manifest = await loadOxideManifestTuple({
          manifestUrl: version.oxide.manifestUrl,
          portal,
          network: profile.network as Network,
          expectedGitSha: version.oxide.expectedGitSha,
          fetchImpl,
        })
        return manifest.underlying as `0x${string}`
      } catch {
        return undefined
      }
    }),
  )
  const unique = [...new Set(vaults.filter((vault): vault is `0x${string}` => !!vault))]
  // The deployed site's keyed RPC comes first. Public fallbacks need archive reads; Cloudflare
  // serves them browser-side, while several public nodes reject the historical call.
  const rpcUrls = [
    import.meta.env.VITE_L1_RPC_URL,
    "https://cloudflare-eth.com",
    version.l1RpcUrl,
  ].filter((url): url is string => !!url)
  let rates: (SavingsRate | undefined)[] = []
  for (const url of rpcUrls) {
    const rpc =
      deps.l1?.(url) ??
      createPublicClient({ transport: http(url, { timeout: 3_000, retryCount: 0 }) })
    rates = await Promise.all(
      unique.map(async (vault) => {
        try {
          return await vaultYearlyRate(rpc, vault)
        } catch {
          return undefined
        }
      }),
    )
    if (rates.some((rate) => rate !== undefined)) break
  }
  const found = rates.filter((rate): rate is SavingsRate => rate !== undefined)
  return found.sort((a, b) => (a.rate > b.rate ? -1 : a.rate < b.rate ? 1 : 0))[0]
}
