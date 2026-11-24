/** The session's refund recovery over the page's L1 reads, sized and recorded under the ask rules. */
import {
  bestEffort,
  createRegistrationRecovery,
  healRegistrationDeposits,
  loadDepositTokens,
  sipaFundingTokens,
  tokenMetadata,
  type DepositTokenFacts,
  type Page,
  type RegistrationFacts,
  type RegistrationRecovery,
  type RegistrationRecoveryDeps,
  type RegistrationSeedStores,
} from "@obsidion/front-core/headless"
import { admissionFloor, refundedEntry } from "../../registration/admission"
import type { AskRules } from "../../registration/registrationAsk"

/** What the recovery reads from the page: the accepted tokens, the L1 client and the clock. */
export type RecoveryPage = DepositTokenFacts & RegistrationFacts & Pick<Page, "now">

export function registrationRecovery(
  rules: AskRules,
  own: RegistrationSeedStores &
    Pick<RegistrationRecoveryDeps, "registrations" | "sipaDeposits"> & { page: RecoveryPage },
): RegistrationRecovery {
  const { page } = own
  return createRegistrationRecovery({
    registrations: own.registrations,
    sipaDeposits: own.sipaDeposits,
    l1: () => page.chain.l1Client(),
    fundingTokens: (fee) => sipaFundingTokens(page, fee, "registration"),
    // The listed decimals when the table reads, the token's own otherwise: a failed table read
    // must not leave a confirmed refund unsized.
    decimalsOf: async (token) => {
      const listed = await bestEffort("unknown", loadDepositTokens(page, "registration"))
      const row = listed?.options.find((t) => t.address.toLowerCase() === token.toLowerCase())
      return row?.decimals ?? (await tokenMetadata(page, token)).decimals
    },
    admissionFloor: (record) => admissionFloor(rules, record),
    entryFor: (record, refund) => refundedEntry(rules, record, refund),
    heal: (networkId) => healRegistrationDeposits(own, page, networkId),
  })
}
