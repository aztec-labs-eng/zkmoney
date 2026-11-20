// What the page notes once a sponsored batch lands, as the web wallet's sponsored flows do.
import { subscriptionKey, type Store, type SubscriptionChecks } from "@obsidion/front-core/headless"
import type { ClaimSponsorContext, FpcRefuelTarget, ObsidionAccount } from "@obsidion/sdk"

export interface SponsorMinedDeps {
  subscriptions: Pick<SubscriptionChecks, "landed">
  account: ObsidionAccount
  /** The FPCs the account's batches owe a refuel check, by address. */
  owed: Store<ReadonlyMap<string, FpcRefuelTarget>>
}

/**
 * Notes a batch of the account's that landed on `sponsor`: the subscribe it carried, so the next
 * batch rides without asking again, and the refuel check its FPC is owed. A failed note only warns,
 * so nothing after the batch lands fails it.
 */
export const sponsorMined =
  ({ subscriptions, account, owed }: SponsorMinedDeps) =>
  (sponsor: ClaimSponsorContext): void => {
    try {
      if (sponsor.subscribe)
        subscriptions.landed(subscriptionKey(account, sponsor.fpcAddress, sponsor.railId))
      const fpc = { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact }
      owed.set(new Map(owed.get()).set(fpc.address.toString(), fpc))
    } catch (e) {
      console.warn("[sponsor] a landed batch's bookkeeping failed:", e)
    }
  }
