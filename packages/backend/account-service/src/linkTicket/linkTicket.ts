/**
 * Server side of the link ticket: a link SIPA that we funded stands behind a signup, as a paylink
 * stands behind a golden ticket. Every fact is public on L1, so the check is two reads and a
 * signature of the link key. The ticket then spends through the golden ticket store.
 */
import {
  type Address,
  type Hex,
  type PublicClient,
  encodePacked,
  isAddressEqual,
  keccak256,
  verifyMessage,
} from "viem"
import {
  predictLinkSipaAddressLocally,
  readLinkSipaState,
  type LinkSipaArgs,
} from "@obsidion/l1-contracts/link_sipa.js"
import { HttpError } from "../httpError.js"

export interface LinkTicketConfig {
  /** The LinkSIPAFactory whose links buy a ticket. */
  factory: Address
  /** The L1 token a link must hold: the registration fee token. */
  token: Address
  /** Minimum link balance, in the token's atomic units. */
  threshold: bigint
  /** The funders whose links buy a ticket. A link anyone else funded buys none. */
  funders: readonly Address[]
  /** How long before its expiry a link stops buying a ticket, so the claim has time to land. */
  expiryMarginSeconds: number
  /** Redemption refused and no offer advertised; tickets already redeemed keep pricing their claims. */
  paused: boolean
}

/** What the link ticket route reads from L1. */
export interface LinkTicketChain {
  /** The link SIPA's balance of the ticket token and whether its claim ran. */
  linkState(args: LinkSipaArgs): Promise<{ balance: bigint; claimed: boolean }>
  /** Chain time in unix seconds. */
  now(): Promise<number>
}

export function l1LinkTicketChain(
  client: PublicClient,
  config: Pick<LinkTicketConfig, "factory" | "token">,
): LinkTicketChain {
  return {
    linkState: (args) => readLinkSipaState(client, config.factory, args, config.token),
    now: async () => Number((await client.getBlock({ blockTag: "latest" })).timestamp),
  }
}

/** What the link key signs to hand its ticket to `subject`. */
export const LINK_TICKET_KEY_MESSAGE = (sipa: string, subject: string) =>
  `OBSIDION_ACCT_AUTH_V1:LINK_TICKET_KEY:${sipa.toLowerCase()}:${subject.toLowerCase()}`

/** The ticket store's key for a link SIPA: one ticket per link, on one chain. */
export function linkTicketNullifier(chainId: bigint, sipa: Address): Hex {
  return keccak256(encodePacked(["string", "uint256", "address"], ["LINK_SIPA_TICKET", chainId, sipa]))
}

/**
 * Checks that `subject` holds the key of a link that still buys a ticket, and returns the
 * ticket's nullifier. Throws the refusal otherwise.
 */
export async function verifyLinkTicket(
  config: LinkTicketConfig,
  chain: LinkTicketChain,
  chainId: bigint,
  input: { args: LinkSipaArgs; subject: string; signature: Hex },
): Promise<Hex> {
  if (!config.funders.some((funder) => isAddressEqual(funder, input.args.funder))) {
    throw new HttpError(403, "link_funder_not_accepted")
  }
  const sipa = predictLinkSipaAddressLocally(config.factory, input.args)
  const signed = await verifyMessage({
    address: input.args.linkKey,
    message: LINK_TICKET_KEY_MESSAGE(sipa, input.subject),
    signature: input.signature,
  }).catch(() => false)
  if (!signed) throw new HttpError(400, "link_ticket_invalid")

  const [state, now] = await Promise.all([chain.linkState(input.args), chain.now()])
  if (state.claimed) throw new HttpError(409, "link_claimed")
  if (input.args.expiry <= BigInt(now + config.expiryMarginSeconds)) {
    throw new HttpError(400, "link_expired")
  }
  if (state.balance < config.threshold) throw new HttpError(400, "link_below_threshold")
  return linkTicketNullifier(chainId, sipa)
}
