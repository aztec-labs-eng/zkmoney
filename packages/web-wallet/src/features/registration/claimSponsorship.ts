/**
 * The page's reads for front-core's `accountRailSponsor`, for the session's account: the subscribe
 * leg a ClaimFPC-sponsored batch may carry is composed there.
 */
import type { Hex } from "viem"
import {
  accountRailSponsor,
  rollupScanFloor,
  subscriptionKey,
  type AccountRailDeps,
  type ClaimSponsorRailDeps,
  type ClaimSponsorRailOptions,
  type SponsorAccounts,
} from "@obsidion/front-core"
import type { ClaimSponsorContext, ObsidionAccount } from "@obsidion/sdk"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { l1PublicClient } from "../../config/oxideTuple"
import { collectOnboardingKeys, sessionOwnsAccount } from "../../session/account"
import { loadOxideGenerations } from "./oxideGenerations"
import { generationAddresses } from "./generationAddresses"
import type { Session, SponsorParts } from "../../session/session"

export interface ClaimSponsorDeps extends ClaimSponsorRailDeps {
  session: SponsorParts
  account: ObsidionAccount
}

export type SponsorAccountsResolver = (
  deps: ClaimSponsorDeps,
  sponsor: ClaimSponsorContext,
) => Promise<SponsorAccounts>

/** `accountRailSponsor` over this page, for the session's account. */
export async function claimSponsorContext(
  deps: ClaimSponsorDeps,
  railName: string,
  opts: ClaimSponsorRailOptions = {},
): Promise<ClaimSponsorContext> {
  return accountRailSponsor(accountRail(deps), railName, opts)
}

/** What an account's rail reads on this page, for the session's account. */
export function accountRail(deps: ClaimSponsorDeps): AccountRailDeps {
  const { session, wallet, contractService } = deps
  const { page } = session
  return {
    subscriptionChecks: session.subscriptionChecks,
    wallet,
    contractService,
    accounts: (sponsor) => page.sponsors.accounts(deps, sponsor),
    ownsAccount: (account) => sessionOwnsAccount(session, account),
    keys: (account) => collectOnboardingKeys(session, account),
    generations: () => loadOxideGenerations(wallet, contractService, page),
    addressOn: (keys, l2Address) =>
      generationAddresses(page, keys.pubkeyHex)(keys.secretKey, l2Address),
    token: async () => (await page.chain.oxideTuple.read()).l2Token,
    tuple: () => page.chain.oxideTuple.read(),
    gateChain: () => {
      const publicClient = l1PublicClient(page.config)
      return {
        publicClient,
        portal: page.config.oxideProfile.portal as Hex,
        l1ChainId: page.config.l1ChainId,
        scanFloor: (rollupVersion) => rollupScanFloor(page.chain, publicClient, rollupVersion),
      }
    },
    l1Client: () => l1PublicClient(page.config),
    nameClaims: session.nameClaims,
    tag: () => session.identity.get().value?.handle,
  }
}

type SubscriptionSession = Pick<Session, "subscriptionChecks">

/** Record a landed subscribe so the next batch on this rail rides `sponsor` without re-reading. */
export function noteSubscribed(
  deps: { session: SubscriptionSession; account: ObsidionAccount },
  fpcAddress: AztecAddress,
  railId: number,
): void {
  deps.session.subscriptionChecks.landed(subscriptionKey(deps.account, fpcAddress, railId))
}
