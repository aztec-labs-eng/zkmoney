/**
 * Where the card reads a donation link and its total: the config profile names the node and the
 * pinned oxide deployment, whose withdrawal executors pay every donation out on Ethereum.
 */
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { loadOxideManifestTuple } from "@obsidion/core/oxide"
import { createPublicClient, erc20Abi, http, isAddress, type Address } from "viem"
import { l1LogWindow, l1RpcUrl, profileUrl } from "./cardConfig"
import {
  decodeLinkFragment,
  donationTotal,
  LinkKind,
  lookUpDonation,
  type DonationLink,
} from "./donationSdk"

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

type Env = Record<string, string | undefined>

/** A code that is no donation link resolves to nothing, with no read. */
const NO_LINK: CardSource = {
  donation: async () => undefined,
  total: async () => ({ total: 0n, count: 0 }),
}

export async function cardSource(env: Env, code: string): Promise<CardSource> {
  const decoded = decodeLinkFragment(code)
  if (decoded?.kind !== LinkKind.Donation) return NO_LINK
  const { seed } = decoded
  const { version } = resolveVersion(await fetchConfigProfile(profileUrl(env)))
  const node = { url: version.nodeUrl, apiKey: env.VITE_XCARD_NODE_API_KEY || undefined }
  // The first lookup needs only the node, so it runs while the manifest loads; a later one reads again.
  let first: Promise<DonationLink | undefined> | undefined = lookUpDonation(node, seed)
  first.catch(() => {})
  const tuple = await loadOxideManifestTuple({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: Network.MAINNET,
    expectedGitSha: version.oxide.expectedGitSha,
  })
  const l1 = createPublicClient({ transport: http(l1RpcUrl(env)) })
  const token = tuple.token as Address
  const portal = tuple.portal as Address
  const payers = [tuple.plainWithdrawalExecutor, tuple.stablecoinWithdrawalExecutor].filter(
    (payer): payer is Address => payer !== undefined && isAddress(payer),
  )
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }))
  // Each read adds the blocks since the last one, from the deployment's first.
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
      const head = await l1.getBlockNumber({ cacheTime: 0 })
      if (head < read.from) return { total: read.total, count: read.count }
      const added = await donationTotal(l1, {
        token,
        recipient: link.recipient,
        payers,
        portal,
        fromBlock: read.from,
        toBlock: head,
        window: l1LogWindow(env),
      })
      read = { from: head + 1n, total: read.total + added.total, count: read.count + added.count }
      return { total: read.total, count: read.count }
    },
  }
}
