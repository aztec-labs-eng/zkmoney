import { useState } from "react"
import * as actual from "../../../src/features/paylink/goldenTicketOffer"
import { isDemoMode } from "../../../src/dev/demoFlag"
export * from "../../../src/features/paylink/goldenTicketOffer"

/** `?ticketFixture=on` offers tickets at a $20 threshold; otherwise the network issues none. */
function demoOffer(): actual.GoldenTicketOffer | null {
  if (new URLSearchParams(location.search).get("ticketFixture") !== "on") return null
  return {
    threshold: (20n * 10n ** 18n).toString(),
    schedule: { fee: (5n * 10n ** 17n).toString(), minDeposit: "0" },
  }
}

export const fetchGoldenTicketOffer: typeof actual.fetchGoldenTicketOffer = async () =>
  isDemoMode() ? demoOffer() : actual.fetchGoldenTicketOffer()

// Demo mode is fixed for the page's life, so the hook order never changes between renders.
export const useGoldenTicketOffer: typeof actual.useGoldenTicketOffer = () => {
  if (!isDemoMode()) return actual.useGoldenTicketOffer()
  // eslint-disable-next-line react-hooks/rules-of-hooks -- see above
  const [offer] = useState(demoOffer)
  return { offer, failed: false, retry: () => {} }
}
