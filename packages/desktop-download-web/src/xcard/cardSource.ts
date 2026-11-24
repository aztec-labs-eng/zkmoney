/**
 * Where the card reads a donation link and its total: the config profile names the node and the
 * pinned oxide deployment, whose withdrawal executors pay every donation out on Ethereum.
 */
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import {
  decodeLinkFragment,
  donationTotal,
  LinkKind,
  lookUpDonation,
  type DonationLink,
} from "@obsidion/sdk/donation"
import { createPublicClient, erc20Abi, http, isAddress, type Address, type PublicClient } from "viem"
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

/** Blocks behind the head the total waits for, so a reorg cannot move a block it has counted. */
export const SETTLED_BLOCKS = 12n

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
  const token = tuple.token as Address
  const portal = tuple.portal as Address
  const payers = [tuple.plainWithdrawalExecutor, tuple.stablecoinWithdrawalExecutor].filter(
    (payer): payer is Address => payer !== undefined && isAddress(payer),
  )
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }))
  // Each read adds the settled blocks since the last one, from the deployment's first.
  let read = {
    from: tuple.deployedAtBlock === undefined ? 0n : BigInt(tuple.deployedAtBlock),
    total: 0n,
    count: 0,
  }
  return {
    async donation() {
      const lookup = first ?? lookUpDonation(node, seed)
      first = undefined
      const link = await lookup
      return link && { link, decimals }
    },
    async total({ link }) {
      const settled = (await l1.getBlockNumber({ cacheTime: 0 })) - SETTLED_BLOCKS
      if (settled < read.from) return { total: read.total, count: read.count }
      const added = await donationTotal(l1, {
        token,
        recipient: link.recipient,
        payers,
        portal,
        fromBlock: read.from,
        toBlock: settled,
        window: l1LogWindow(env),
      })
      read = { from: settled + 1n, total: read.total + added.total, count: read.count + added.count }
      return { total: read.total, count: read.count }
    },
  }
}
