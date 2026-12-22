/**
 * Where the card reads a donation link's total: the tier's config profile names the pinned oxide
 * deployment, whose withdrawal executors pay every donation out on Ethereum.
 */
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import type { Network } from "@obsidion/core/constants"
import { deploymentMultiStepExecutor, loadOxideDeployment } from "@obsidion/core/oxide"
import {
  donationSource,
  donationTally,
  type DonationLink,
  type DonationTally,
} from "@obsidion/sdk/donation"
import { createPublicClient, erc20Abi, http, type PublicClient } from "viem"

/** The span most public RPCs allow one log read. */
const LOG_WINDOW_BLOCKS = 10_000n

export interface CardSource {
  /** The withdrawal token's decimals. */
  decimals: number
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
  const { deployment, pinned } = await loadOxideDeployment({
    manifestUrl: version.oxide.manifestUrl,
    portal: version.oxide.portal,
    network: profile.network as Network,
    expectedGitSha: version.oxide.expectedGitSha,
    fetchImpl,
  })
  const rpcUrl = deps.l1RpcUrl || version.l1RpcUrl
  const l1 = deps.l1?.(rpcUrl) ?? createPublicClient({ transport: http(rpcUrl) })
  const { tuple } = pinned
  const executor = deploymentMultiStepExecutor(deployment.features ?? [])
  const source = donationSource(tuple, executor?.address)
  const decimals =
    tuple.l2TokenImmutables?.decimals ??
    (await l1.readContract({ address: source.token, abi: erc20Abi, functionName: "decimals" }))
  let tally: DonationTally | undefined
  return {
    decimals,
    total: () =>
      (tally ??= donationTally(l1, source, link.recipient, { window: LOG_WINDOW_BLOCKS })).read(),
  }
}
