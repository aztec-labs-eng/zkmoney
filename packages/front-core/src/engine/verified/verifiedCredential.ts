import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  readCredential,
  type HeldCredential,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"
import { selectVerifiedRoutes, type VerifiedDepositsProfile } from "./verifiedRoutes"

/** What a verified read takes of its page: the features document's `verifiedDeposits`. */
export interface VerifiedPage {
  config: { features: { verifiedDeposits?: VerifiedDepositsProfile } }
  chain: Pick<ChainFacts, "oxideDeployment">
}

/**
 * The account's zkPassport credential for the policy of the route's `verification`: null without
 * one, or without a route. Read once; a caller refreshes it once an `issue` settles.
 */
export function verifiedCredential(
  page: VerifiedPage & { query: QueryFactory },
  needs: { wallet: Service<ObsidionWallet>; account: Service<ObsidionAccount> },
): QueryEntry<HeldCredential | null> {
  return page.query<[], HeldCredential | null>("verifiedCredential", {
    async load(signal) {
      const { deployment } = await page.chain.oxideDeployment.read(signal)
      const routes = selectVerifiedRoutes(deployment, page.config.features.verifiedDeposits)
      if (!routes) return null
      const [wallet, account] = await Promise.all([
        needs.wallet.ready(signal),
        needs.account.ready(signal),
      ])
      const { credentials, policyId } = routes.bridge.verification
      return readCredential(
        wallet,
        AztecAddress.fromStringUnsafe(credentials),
        account.getAddress(),
        policyId,
      )
    },
  })()
}
