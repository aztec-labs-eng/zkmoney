/**
 * A link SIPA in the wallet: an L1 address a funder paid, whose key rides in the link. The link page
 * stashes the link for the tab, a signup spends its ticket and its registration's broadcast makes
 * the link pay the registration address.
 */
import type { Address, PublicClient } from "viem"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import { isBaseUnits } from "@obsidion/core/constants"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { readLinkSipaState } from "@obsidion/l1-contracts/link_sipa.js"
import {
  decodeLinkSipaLink,
  linkSipaArgsOf,
  linkSipaTransferOperation,
  type BroadcasterContract,
  type LinkSipaLink,
} from "@obsidion/sdk"
import { AccountServiceClient } from "../../oxide/accountServiceClient"
import type { ChainFacts } from "../../oxide/chainFacts"
import { WalletError } from "../errors"
import type { PageChainCore } from "../page/pageChain"
import type { TabStash } from "../page/page"
import type { QueryEntry, QueryFactory } from "../runtime/query"

export const LINK_SIPA_STASH_KEY = "obsidion.pending-link-sipa"

/** How often an open link page reads the link again. */
const LINK_SIPA_REFRESH_MS = 15_000

export function stashLinkSipa(stash: TabStash, fragment: string): void {
  stash.set(LINK_SIPA_STASH_KEY, fragment)
}

/** The link waiting on this tab, or null. A fragment that no longer decodes is no link. */
export function peekLinkSipa(stash: TabStash): { fragment: string; link: LinkSipaLink } | null {
  const fragment = stash.get(LINK_SIPA_STASH_KEY)
  const link = fragment === null ? undefined : decodeLinkSipaLink(fragment)
  return fragment !== null && link ? { fragment, link } : null
}

/** Clears only `fragment`'s link: a settled claim must not drop a newer stash. */
export function clearLinkSipa(stash: TabStash, fragment: string): void {
  if (stash.get(LINK_SIPA_STASH_KEY) === fragment) stash.remove(LINK_SIPA_STASH_KEY)
}

/** The deployment's link SIPA factory and the token its links hold: the fee token. */
export function linkSipaDeployment(tuple: OxideEnvTuple): { factory: Address; token: Address } {
  if (!tuple.linkSipaFactory)
    throw new WalletError("config.invalid", "the deployment publishes no link SIPA factory")
  return { factory: tuple.linkSipaFactory as Address, token: bridgeUnderlying(tuple) as Address }
}

/**
 * The call that makes a link SIPA pay `target`: the link's signed claim, for a relayer to run. The
 * sweep broadcast beside it waits for the balance the claim brings. Empty for a link that cannot
 * pay, which leaves the address to be funded another way: one claimed, expired or holding nothing.
 */
export async function linkFundingCalls(
  l1: PublicClient,
  broadcaster: BroadcasterContract,
  args: { factory: Address; token: Address; chainId: bigint; link: LinkSipaLink; target: Address },
): Promise<ContractFunctionInteraction[]> {
  const { factory, token, link } = args
  const [state, block] = await Promise.all([
    readLinkSipaState(l1, factory, linkSipaArgsOf(link), token),
    l1.getBlock({ blockTag: "latest" }),
  ])
  if (state.claimed || state.balance === 0n || block.timestamp >= link.expiry) return []
  return [broadcastL1Operation(broadcaster, await linkSipaTransferOperation(args))]
}

/** What the claim server gives a new account for a link, base units. */
export interface LinkTicketOffer {
  threshold: string
  schedule: { fee: string; minDeposit: string }
}

/** A link as L1 and the claim server have it, at one L1 block. */
export interface LinkSipaRead {
  /** The link's balance of the fee token, base units. */
  amount: bigint
  /** A claim ran: whatever the address holds now goes back to the funder. */
  claimed: boolean
  /** Unix seconds. A claim runs only before it. */
  expiry: bigint
  /** The L1 block's time, unix seconds. */
  now: bigint
  /** The ticket this link buys a new account, or null when the server takes none for its funder. */
  ticket: LinkTicketOffer | null
}

async function fetchLinkTicketOffer(
  accountServiceUrl: string,
  funder: Address,
): Promise<LinkTicketOffer | null> {
  const { linkTicket } = await new AccountServiceClient(accountServiceUrl, {
    readOnly: true,
  }).domainInfo()
  if (!linkTicket) return null
  if (!isBaseUnits(linkTicket.threshold))
    throw new WalletError("unknown", "invalid link ticket threshold")
  const accepted = linkTicket.funders.some((f) => f.toLowerCase() === funder.toLowerCase())
  return accepted ? { threshold: linkTicket.threshold, schedule: linkTicket.schedule } : null
}

export type PageLinkSipa = (fragment: string) => QueryEntry<LinkSipaRead>

/** Each link's read, by fragment, read again while a page shows it. */
export function pageLinkSipa(
  query: QueryFactory,
  deps: {
    chain: Pick<ChainFacts, "feeTokenBridgeTuple"> & Pick<PageChainCore, "l1Client">
    accountServiceUrl: string
  },
): PageLinkSipa {
  return query<[string], LinkSipaRead>("linkSipa", {
    load: async (fragment, signal) => {
      const link = decodeLinkSipaLink(fragment)
      // The page decodes the fragment before it reads the link.
      if (!link)
        throw new WalletError("invariant", "a link SIPA read of a fragment that is no link")
      const { factory, token } = linkSipaDeployment(
        await deps.chain.feeTokenBridgeTuple.read(signal),
      )
      const l1 = deps.chain.l1Client()
      const [state, block, ticket] = await Promise.all([
        readLinkSipaState(l1, factory, linkSipaArgsOf(link), token),
        l1.getBlock({ blockTag: "latest" }),
        fetchLinkTicketOffer(deps.accountServiceUrl, link.funder),
      ])
      return {
        amount: state.balance,
        claimed: state.claimed,
        expiry: link.expiry,
        now: block.timestamp,
        ticket,
      }
    },
    poll: LINK_SIPA_REFRESH_MS,
  })
}
