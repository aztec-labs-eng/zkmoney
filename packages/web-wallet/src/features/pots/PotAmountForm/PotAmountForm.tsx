import { useState } from "react"
import { exceedsBalance } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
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
 * An amount and the button that sends it, disabled while the text is no amount what it `spends`
 * from covers, or one `limit` refuses.
 */
export function PotAmountForm({
  spends,
  initial,
  limit,
  action,
  run,
  incomplete,
  testId,
}: {
  /** The wallet's balance, or what the pot holds. */
  spends: "wallet" | { pot: bigint }
  initial: string
  /** Why the amount cannot go, if it cannot. */
  limit: (atomic: bigint) => string | undefined
  /** The button's label for the amount typed, "" for none. */
  action: (amount: string) => string
  run: (atomic: bigint, label: string) => Promise<unknown>
  /** The rest of the form is not filled in. */
  incomplete?: boolean
  testId: string
}) {
  const session = useSession()
  const decimals = useDecimals()
  const wallet = useStore(session.balances.view)
  const flowActive = useUserFlowActive()
  const busyLabel = useBusyLabel()
  const [text, setText] = useState(initial)
  const atomic = typedAmount(text, decimals)
  const fromWallet = spends === "wallet"
  const over =
    atomic !== undefined && (fromWallet ? exceedsBalance(wallet, atomic) : atomic > spends.pot)
  const problem = text
    ? atomic === undefined
      ? copy.invalid
      : over
      ? fromWallet
        ? copy.overBalance
        : copy.overPot
      : limit(atomic)
    : undefined
  const available = fromWallet
    ? wallet.main && fmt(copy.available, { amount: usdAtomic(wallet.main.atomic, decimals) })
    : fmt(copy.inPot, { amount: usdAtomic(spends.pot, decimals) })
  return (
    <>
      <TextField
        label={copy.amount}
        inputMode="decimal"
        value={text}
        onChange={(v) => setText(decimalInput(v))}
        error={problem}
      />
      {available && <span className={styles.available}>{available}</span>}
      <PrimaryGradientButton
        title={flowActive ? busyLabel : action(atomic ? usdAtomic(atomic, decimals) : "")}
        isDisabled={!atomic || !!problem || flowActive || incomplete}
        onClick={() => atomic && void run(atomic, usdAtomic(atomic, decimals))}
        testId={testId}
      />
    </>
  )
}
