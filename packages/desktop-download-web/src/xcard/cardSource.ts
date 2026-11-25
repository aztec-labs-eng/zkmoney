/**
 * Where the card reads a donation link and its total: the config profile names the node and the
 * pinned oxide deployment, whose withdrawal executors pay every donation out on Ethereum.
 */
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import {
  decodeLinkFragment,
  donationSource,
  donationTally,
  LinkKind,
  lookUpDonation,
  type DonationLink,
  type DonationTally,
} from "@obsidion/sdk/donation"
import { createPublicClient, erc20Abi, http, type PublicClient } from "viem"
import { l1LogWindow, l1RpcUrl, profileUrl } from "./cardConfig"

export interface Donation {
  link: DonationLink
  /** The withdrawal token's decimals. */
  decimals: number
}

export interface CardSource {
  /** The link the seed stands for; undefined until its announce transaction lands. */
  donation(): Promise<Donation | undefined>
  total(donation: Donation): Promise<{ total: bigint; count: number }>
}

/** What the card reads Ethereum through. */
export type CardL1 = Pick<PublicClient, "getBlockNumber" | "getLogs" | "readContract">

type Env = Record<string, string | undefined>

/** A code that is no donation link resolves to nothing, with no read. */
const NO_LINK: CardSource = {
  donation: async () => undefined,
  total: async () => ({ total: 0n, count: 0 }),
}

export async function cardSource(
  env: Env,
  code: string,
  deps: { fetch?: typeof fetch; l1?: CardL1 } = {},
): Promise<CardSource> {
  const decoded = decodeLinkFragment(code)
  if (decoded?.kind !== LinkKind.Donation) return NO_LINK
  const { seed } = decoded
  const fetchImpl = deps.fetch ?? fetch
  const { version } = resolveVersion(await fetchConfigProfile(profileUrl(env), { fetchImpl }))
  const node = {
    url: version.nodeUrl,
    apiKey: env.VITE_XCARD_NODE_API_KEY || undefined,
    fetch: fetchImpl,
  }
  // The first lookup needs only the node, so it runs while the manifest loads; a later one reads again.
  let first: Promise<DonationLink | undefined> | undefined = lookUpDonation(node, seed)
  first.catch(() => {})
  const tuple = await loadOxideManifestTuple({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: Network.MAINNET,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })
  const l1 = deps.l1 ?? createPublicClient({ transport: http(l1RpcUrl(env)) })
  const source = donationSource(tuple)
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: source.token, abi: erc20Abi, functionName: "decimals" }))
  let tally: DonationTally | undefined
  return {
    async donation() {
      const lookup = first ?? lookUpDonation(node, seed)
      first = undefined
      const link = await lookup
      return link && { link, decimals }
    },
    total: ({ link }) =>
      (tally ??= donationTally(l1, source, link.recipient, { window: l1LogWindow(env) })).read(),
  }
}
