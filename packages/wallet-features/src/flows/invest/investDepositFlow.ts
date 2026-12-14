import {
  isTagPresentationPending,
  type Session,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { openDepositHandOutFlow } from "../deposit/depositHandOutFlow"

type DepositSession = Pick<
  Session,
  "identity" | "registrations" | "sipaAddresses" | "sipaDeposits"
> & {
  page: { platform: Pick<WalletPlatform, "telemetry" | "errors" | "now"> }
}

export interface InvestDepositFlow {
  /** The sheet's address, once handed out. */
  handOut: Pick<ReturnType<typeof openDepositHandOutFlow>, "state">
  start(signal: AbortSignal): void
}

/**
 * An Invest deposit sheet's address: the account's deposit address, handed out when the sheet
 * shows. None is derived while the account's name is still being claimed.
 */
export function openInvestDepositFlow({
  identity,
  registrations,
  sipaAddresses,
  sipaDeposits,
  page,
}: DepositSession): InvestDepositFlow {
  const handOut = openDepositHandOutFlow(
    () => ({ sheetOpen: true }),
    () => {
      const { value } = identity.get()
      const claiming = isTagPresentationPending(registrations, value)
      return {
        handle: value?.handle,
        account: value?.address,
        addresses: (!claiming && sipaAddresses) || undefined,
      }
    },
    sipaDeposits.view,
    page.platform,
  )
  return {
    handOut,
    start(signal: AbortSignal) {
      handOut.start(signal)
      void handOut.handOut()
    },
  }
}
