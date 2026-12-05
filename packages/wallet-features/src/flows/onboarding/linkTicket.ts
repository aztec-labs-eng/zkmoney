/**
 * A signup that came from a link SIPA spends the link's ticket before the NameClaim, so the claim
 * quotes the ticket schedule. The link's key signs the ticket over to the signup's bootstrap key.
 */
import type { Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { linkSipaAddressOf, linkSipaArgsOf } from "@obsidion/sdk"
import {
  type AccountServiceClient,
  accountServiceRefusal,
  clearLinkSipa,
  WalletError,
  deriveBootstrapKey,
  LINK_TICKET_KEY_MESSAGE,
  type OnboardingKeys,
  peekLinkSipa,
  type TabStash,
} from "@obsidion/front-core/headless"
import type { TicketRedemption } from "./tagClaim"

/**
 * Redeems the ticket of the link stashed on this tab. No link, or a network that takes no link
 * tickets, leaves the claim to quote the name's own price. Any other refusal throws before the
 * claim is signed: a link that was claimed, expired or holds too little buys nothing.
 */
export async function redeemStashedLinkTicket(
  stash: TabStash,
  accountService: Pick<AccountServiceClient, "domainInfo" | "redeemLinkTicket">,
  keys: Pick<OnboardingKeys, "secretKey">,
): Promise<TicketRedemption> {
  const stashed = peekLinkSipa(stash)
  if (!stashed) return "none"
  const { linkTicket } = await accountService.domainInfo()
  if (!linkTicket) return "unavailable"
  const { link } = stashed
  const args = linkSipaArgsOf(link)
  // The passkey MSK determines the bootstrap EOA. The link's key and the redeem POST both name it.
  const owner = deriveBootstrapKey(keys.secretKey).address.toLowerCase() as Hex
  try {
    await accountService.redeemLinkTicket({
      linkKey: args.linkKey,
      funder: args.funder,
      expiry: args.expiry.toString(),
      signature: await privateKeyToAccount(link.key).signMessage({
        message: LINK_TICKET_KEY_MESSAGE(linkSipaAddressOf(linkTicket.factory, link), owner),
      }),
      owner,
    })
  } catch (err) {
    const refusal = accountServiceRefusal(err)
    if (!refusal) throw err
    if (Number(refusal.status) === 503 && refusal.error === "ticket_paused") return "unavailable"
    // The link buys nothing any more, so the tab stops offering it: a second try signs up at the
    // name's own price.
    clearLinkSipa(stash, stashed.fragment)
    throw new WalletError("registration.ticketRefused", refusal.error)
  }
  return "redeemed"
}
