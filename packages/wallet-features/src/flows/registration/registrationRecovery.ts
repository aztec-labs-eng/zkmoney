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
