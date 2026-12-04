import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  readCredential,
  type HeldCredential,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { selectVerifiedRoutes, type VerifiedPage } from "../balances/verifiedLine"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Service } from "../runtime/service"

/**
 * The account's zkPassport credential for the verified bridge's policy: null without one, or
 * without a verified bridge. Read once; a caller refreshes it once an `issue` settles.
 */
export function verifiedCredential(
  page: VerifiedPage & { query: QueryFactory },
  needs: { wallet: Service<ObsidionWallet>; account: Service<ObsidionAccount> },
): QueryEntry<HeldCredential | null> {
  return page.query<[], HeldCredential | null>("verifiedCredential", {
    async load(signal) {
      const { deployment } = await page.chain.oxideDeployment.read(signal)
      const routes = selectVerifiedRoutes(deployment, page.config.features.verifiedPortal)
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
