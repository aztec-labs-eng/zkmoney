import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { deploymentHoldings, holdingCatalog, loadOxideDeployment } from "@obsidion/core/oxide"
import { RATE_WINDOW_BLOCKS, highestRate, yearlyRate } from "@obsidion/core/savingsRate"
import { createPublicClient, erc20Abi, erc4626Abi, http, type PublicClient } from "viem"
import { tierApex } from "../../tier"

const RATE_TIMEOUT_MS = 2_500

type L1 = Pick<PublicClient, "getBlockNumber" | "readContract">

/** A vault's live yearly rate, at `RATE_SCALE`; undefined before it is a window old. */
export async function vaultYearlyRate(l1: L1, vault: `0x${string}`): Promise<bigint | undefined> {
  const block = await l1.getBlockNumber({ cacheTime: 0 })
  if (block <= RATE_WINDOW_BLOCKS) return undefined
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
      blockNumber: block - RATE_WINDOW_BLOCKS,
    }),
  ])
  if (now === 0n || then === 0n) return undefined
  return yearlyRate(now, then)
}

/**
 * The rate the wallet's landing advertises: the highest live rate among the holdings the profile
 * lists, picked from the pinned deployment as the wallet picks them. The browser gets only the
 * public profile, manifest and L1 RPC; an unreadable or young vault is skipped.
 */
export async function readSavingsRate(
  hostname: string,
  deps: {
    fetchImpl?: typeof fetch
    l1?: (url: string) => L1
    timeoutMs?: number
  } = {},
): Promise<bigint | undefined> {
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeoutMs = deps.timeoutMs ?? RATE_TIMEOUT_MS
  const apex = tierApex(hostname)
  const profileUrl = `https://cdn.${apex}/profiles/v6/current.json`
  const profile = await fetchConfigProfile(profileUrl, {
    fetchImpl,
    timeoutMs,
  })
  const { version } = resolveVersion(profile)
  const pinned = await loadOxideDeployment({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: profile.network as Network,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })
  const listed = holdingCatalog(
    deploymentHoldings(pinned.deployment, version.portals?.savings),
    version.holdings,
  ).holdings
  const vaults = [...new Set(listed.map(({ held }) => held.underlying as `0x${string}`))]
  // The deployed site's keyed RPC comes first. Public fallbacks need archive reads; Cloudflare
  // serves them browser-side, while several public nodes reject the historical call.
  const rpcUrls = [
    import.meta.env.VITE_L1_RPC_URL,
    "https://cloudflare-eth.com",
    version.l1RpcUrl,
  ].filter((url): url is string => !!url)
  let rates: (bigint | undefined)[] = []
  for (const url of rpcUrls) {
    const rpc =
      deps.l1?.(url) ??
      createPublicClient({ transport: http(url, { timeout: 3_000, retryCount: 0 }) })
    rates = await Promise.all(
      vaults.map((vault) => vaultYearlyRate(rpc, vault).catch(() => undefined)),
    )
    if (rates.some((rate) => rate !== undefined)) break
  }
  return highestRate(rates)
}
