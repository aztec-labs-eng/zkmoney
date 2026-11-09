import { useState } from "react"
import { exceedsBalance, useStore } from "@obsidion/front-core"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { decimalInput, usdAtomic } from "../../../ui/format"
import { useBusyLabel, useUserFlowActive } from "../../operations/operations"
import { typedAmount } from "../potView"
import { useDecimals } from "../usePot"
import copy from "./PotAmountForm.copy"
import styles from "./PotAmountForm.module.css"

/**
 * An amount from the balance and the button that sends it, disabled while the text is no amount
 * the balance covers or `limit` refuses.
 */
export function PotAmountForm({
  initial,
  limit,
  action,
  run,
  testId,
}: {
  initial: string
  /** Why the amount cannot go, if it cannot. */
  limit: (atomic: bigint) => string | undefined
  /** The button's label for the amount typed, "" for none. */
  action: (amount: string) => string
  run: (atomic: bigint, label: string) => Promise<unknown>
  testId: string
}) {
  const session = useSession()
  const decimals = useDecimals()
  const balance = useStore(session.balances.view)
  const flowActive = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const [text, setText] = useState(initial)
  const atomic = typedAmount(text, decimals)
  const problem = text
    ? atomic === undefined
      ? copy.invalid
      : exceedsBalance(balance, atomic)
      ? copy.overBalance
      : limit(atomic)
    : undefined
  return (
    <>
      <TextField
        label={copy.amount}
        inputMode="decimal"
        value={text}
        onChange={(v) => setText(decimalInput(v))}
        error={problem}
      />
      {balance.main && (
        <span className={styles.available}>
          {fmt(copy.available, { amount: usdAtomic(balance.main.atomic, decimals) })}
        </span>
      )}
      <PrimaryGradientButton
        title={flowActive ? busyLabel : action(atomic ? usdAtomic(atomic, decimals) : "")}
        isDisabled={!atomic || !!problem || flowActive}
        onClick={() => atomic && void run(atomic, usdAtomic(atomic, decimals))}
        testId={testId}
      />
    </>
  )
}
