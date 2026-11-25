/**
 * Where the card reads a donation link's total: the tier's config profile names the pinned oxide
 * deployment, whose withdrawal executors pay every donation out on Ethereum, and the features
 * document beside it may tune the card's reads.
 */
import {
  featuresUrl,
  fetchConfigProfile,
  fetchFeaturesDocument,
  resolveVersion,
  type Features,
} from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import {
  donationSource,
  donationTally,
  type DonationLink,
  type DonationTally,
} from "@obsidion/sdk/donation"
import { createPublicClient, erc20Abi, http, type PublicClient } from "viem"

/** The span most public RPCs allow one log read. */
const LOG_WINDOW_BLOCKS = 10_000
const REFRESH_SECONDS = 60

export interface CardSource {
  /** The withdrawal token's decimals. */
  decimals: number
  /** How often the card reads the total again. */
  refreshMs: number
  total(): Promise<{ total: bigint; count: number }>
}

/** What the card reads Ethereum through. */
export type CardL1 = Pick<PublicClient, "getBlockNumber" | "getLogs" | "readContract">

export async function cardSource(
  link: DonationLink,
  profileUrl: string,
  deps: {
    /** The build's keyed L1 RPC, which serves logs back to the deployment; else the profile's. */
    l1RpcUrl?: string
    fetch?: typeof fetch
    l1?: (url: string) => CardL1
  } = {},
): Promise<CardSource> {
  const fetchImpl = deps.fetch ?? fetch
  const profile = await fetchConfigProfile(profileUrl, { fetchImpl })
  const { version } = resolveVersion(profile)
  const expected = { profileId: profile.profileId, network: profile.network }
  // The card runs on its defaults when the tier has no features document.
  const features: Features = await fetchFeaturesDocument(featuresUrl(profileUrl), {
    expected,
    fetchImpl,
  }).then(
    (served) => served.features,
    () => ({}),
  )
  const tuning = features.donationCard
  const tuple = await loadOxideManifestTuple({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: profile.network as Network,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })
  const rpcUrl = deps.l1RpcUrl || version.l1RpcUrl
  const l1 = deps.l1?.(rpcUrl) ?? createPublicClient({ transport: http(rpcUrl) })
  const source = donationSource(tuple)
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: source.token, abi: erc20Abi, functionName: "decimals" }))
  const window = BigInt(tuning?.logWindowBlocks ?? LOG_WINDOW_BLOCKS)
  let tally: DonationTally | undefined
  return {
    decimals,
    refreshMs: (tuning?.refreshSeconds ?? REFRESH_SECONDS) * 1000,
    total: () => (tally ??= donationTally(l1, source, link.recipient, { window })).read(),
  }
}
