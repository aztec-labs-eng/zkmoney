/**
 * Where the card reads a donation link's total: the production config profile names the pinned
 * oxide deployment, whose withdrawal executors pay every donation out on Ethereum.
 */
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import {
  donationSource,
  donationTally,
  type DonationLink,
  type DonationTally,
} from "@obsidion/sdk/donation"
import { createPublicClient, erc20Abi, http, type PublicClient } from "viem"

const PROFILE_URL = "https://cdn.zk.money/profiles/v6/current.json"
/** The profile's own L1 RPC refuses log reads this far back; this gateway serves any origin and a million blocks per read. */
const L1_RPC_URL = "https://mainnet.gateway.tenderly.co"
const L1_LOG_WINDOW = 1_000_000n

export interface CardSource {
  /** The withdrawal token's decimals. */
  decimals: number
  total(): Promise<{ total: bigint; count: number }>
}

/** What the card reads Ethereum through. */
export type CardL1 = Pick<PublicClient, "getBlockNumber" | "getLogs" | "readContract">

export async function cardSource(
  link: DonationLink,
  deps: { fetch?: typeof fetch; l1?: CardL1 } = {},
): Promise<CardSource> {
  const fetchImpl = deps.fetch ?? fetch
  const { version } = resolveVersion(await fetchConfigProfile(PROFILE_URL, { fetchImpl }))
  const tuple = await loadOxideManifestTuple({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: Network.MAINNET,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })
  const l1 = deps.l1 ?? createPublicClient({ transport: http(L1_RPC_URL) })
  const source = donationSource(tuple)
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: source.token, abi: erc20Abi, functionName: "decimals" }))
  let tally: DonationTally | undefined
  return {
    decimals,
    total: () =>
      (tally ??= donationTally(l1, source, link.recipient, { window: L1_LOG_WINDOW })).read(),
  }
}
