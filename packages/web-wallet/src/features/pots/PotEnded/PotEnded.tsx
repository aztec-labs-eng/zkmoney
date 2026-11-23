import type { PotRecord, PotSummary } from "@obsidion/front-core"
import type { PotState } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { usdAtomic } from "../../../ui/format"
import { useBusyLabel, useUserFlowActive } from "../../operations/operations"
import { PotConfirming } from "../PotConfirming/PotConfirming"
import { reportPotError } from "../potErrors"
import { closeAndRefund } from "../potFlows"
import { potDate } from "../potView"
import { useDecimals } from "../usePot"
import shared from "../pots.module.css"
import copy from "./PotEnded.copy"
import styles from "./PotEnded.module.css"

/** An expired pot: this account takes back its part, closing the pot down first when no one has. */
export function PotEnded({
  record,
  state,
  summary,
  confirming,
}: {
  record: PotRecord
  state: PotState
  summary: PotSummary
  /** This account's refund has not landed. */
  confirming: boolean
}) {
  const session = useSession()
  const decimals = useDecimals()
  const flowActive = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const refund = summary.refund
  const refunded = summary.me !== undefined && summary.me.shares === 0n

  const take = async () => {
    try {
      if (refund) await closeAndRefund(session, record, refund)
    } catch (e) {
      reportPotError(e, "pot:refund")
    }
  }

  return (
    <section className={shared.card}>
      <span className={shared.eyebrow}>{copy.title}</span>
      <span className={shared.hint}>
        {fmt(copy.body, { date: potDate(state.config.expiresAt) })}
      </span>
      {refund !== undefined && refund > 0n && (
        <PrimaryGradientButton
          title={flowActive ? busyLabel : fmt(copy.refund, { amount: usdAtomic(refund, decimals) })}
          isDisabled={flowActive}
          onClick={() => void take()}
          testId="pot-refund"
        />
      )}
      {refunded && confirming && <PotConfirming />}
      {refunded && !confirming && <span className={styles.refunded}>{copy.refunded}</span>}
      {refund === 0n && <span className={shared.hint}>{copy.nothing}</span>}
    </section>
  )
}
