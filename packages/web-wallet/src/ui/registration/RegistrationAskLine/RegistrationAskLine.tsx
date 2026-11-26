import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { useStore } from "@obsidion/front-core/react"
import { selectRegistrationAsk } from "@obsidion/wallet-features/registration/registrationAskView"
import {
  formatDepositDue,
  formatDepositSeen,
} from "@obsidion/wallet-features/registration/depositAmounts"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import copy from "@obsidion/wallet-features/registration/RegistrationAskLine/RegistrationAskLine.copy"

/** The registration's ask on the deposit screen, less what its address already holds. */
export function RegistrationAskLine() {
  const { registrationAsk, page } = useSession()
  const ask = useStore(registrationAsk, (facts) =>
    selectRegistrationAsk(facts, page.platform.registrationAsks.admissionRules),
  )
  const decimals = tokenDecimalsForNetwork(page.config.network)
  if (!ask) return null
  return (
    <p className="ww-deposit__ask" data-testid="deposit-registration-ask">
      {ask.total === undefined ? (
        copy.checking
      ) : ask.remaining !== undefined ? (
        <>
          {fmt(copy.partial.lead, {
            seen: formatDepositSeen(ask.seen, decimals),
            total: formatDepositDue(ask.total, decimals),
          })}
          <strong>{formatDepositDue(ask.remaining, decimals)}</strong>
          {copy.partial.tail}
        </>
      ) : (
        <>
          {copy.full.lead}
          <strong>{formatDepositDue(ask.total, decimals)}</strong>
          {copy.full.tail}
        </>
      )}
    </p>
  )
}
