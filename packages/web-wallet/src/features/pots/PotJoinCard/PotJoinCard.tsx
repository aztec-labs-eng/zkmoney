import type { PotState } from "@obsidion/sdk"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { floorToCents, usdAtomic } from "../../../ui/format"
import { PotAmountForm } from "../PotAmountForm/PotAmountForm"
import { useDecimals } from "../usePot"
import shared from "../pots.module.css"
import copy from "./PotJoinCard.copy"
import styles from "./PotJoinCard.module.css"

/** Takes a seat in the pot with a buy-in of at least its minimum; `join` sends it. */
export function PotJoinCard({
  state,
  join,
}: {
  state: PotState
  join: (amount: bigint) => Promise<unknown>
}) {
  const decimals = useDecimals()
  const { minContribution, transferCap } = state.config
  const minimum = usdAtomic(minContribution, decimals)
  return (
    <section className={shared.card}>
      <span className={styles.title}>{copy.title}</span>
      <span className={shared.hint}>{fmt(copy.body, { amount: minimum })}</span>
      <PotAmountForm
        initial={floorToCents(minContribution, decimals)}
        limit={(atomic) =>
          atomic < minContribution
            ? fmt(copy.belowMinimum, { amount: minimum })
            : atomic > transferCap
            ? copy.overCap
            : undefined
        }
        action={(amount) => (amount ? fmt(copy.join, { amount }) : copy.joinNone)}
        run={(atomic) => join(atomic).catch((e: unknown) => showReportableError(e, "pot:join"))}
        testId="pot-join"
      />
    </section>
  )
}
