import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { VaultView } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import { fastWithdrawMax, heldLines } from "@obsidion/wallet-features/card/cardView"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

const EXIT_DELAY = "25 hours"

/**
 * Two ways out. Fast: the Card System co-signs and the funds move at once. Independent: request,
 * wait the exit delay, then complete it with no Card System. A request locks the card.
 */
export function WithdrawPanel({
  flow,
  vault,
  decimals,
  onClose,
}: {
  flow: CardFlow
  vault: VaultView | undefined
  decimals: number
  onClose: () => void
}) {
  const ui = useStore(flow.state)
  const { page } = useSession()
  const [fast, setFast] = useState("")
  const [slow, setSlow] = useState("")
  const busy = ui.busy === "withdraw"
  const max = vault ? fastWithdrawMax(vault) : 0n
  const exit = vault?.exit
  const why = vault ? heldLines(vault.held, decimals) : []
  const ready = exit !== undefined && page.now() >= exit.completableAt * 1000
  return (
    <div className={styles.stack} data-testid="card-withdraw">
      <PanelHeader title={copy.withdraw.title} onBack={onClose} />
      <h3>{copy.withdraw.fastTitle}</h3>
      <p className={styles.muted}>{copy.withdraw.fastBody}</p>
      <TextField
        label={copy.withdraw.fastAmount}
        inputMode="decimal"
        value={fast}
        onChange={setFast}
      />
      <p className={styles.muted}>
        {fmt(copy.withdraw.fastMax, { amount: usdAtomicFloor(max, decimals) })}
      </p>
      {why.length > 0 && (
        <p className={styles.muted}>{fmt(copy.withdraw.blocked, { why: why.join(" ") })}</p>
      )}
      <p className={styles.muted}>{copy.withdraw.cardCreditNote}</p>
      <PrimaryGradientButton
        title={fmt(copy.withdraw.fastSubmit, { amount: fast ? `$${fast}` : "" }).trim()}
        isLoading={busy}
        isDisabled={!/^\d+(\.\d{1,2})?$/.test(fast) || Number(fast) <= 0}
        onClick={() => void flow.withdraw(fast)}
        testId="card-withdraw-fast"
      />
      <h3>{copy.withdraw.slowTitle}</h3>
      <p className={styles.muted}>{fmt(copy.withdraw.slowBody, { delay: EXIT_DELAY })}</p>
      {exit ? (
        <>
          <p>
            {ready
              ? fmt(copy.withdraw.slowReady, {
                  amount: usdAtomicFloor(BigInt(exit.amount), decimals),
                })
              : fmt(copy.withdraw.slowWaiting, {
                  amount: usdAtomicFloor(BigInt(exit.amount), decimals),
                  time: `${formatDateLabel(
                    exit.completableAt * 1000,
                    page.now(),
                  )} ${formatTimeLabel(exit.completableAt * 1000)}`,
                })}
          </p>
          <PrimaryGradientButton
            title={copy.withdraw.slowComplete}
            isLoading={busy}
            isDisabled={!ready}
            onClick={() => void flow.completeExit(BigInt(exit.amount))}
            testId="card-withdraw-complete"
          />
        </>
      ) : (
        <>
          <TextField
            label={copy.withdraw.fastAmount}
            inputMode="decimal"
            value={slow}
            onChange={setSlow}
          />
          <PrimaryGradientButton
            title={copy.withdraw.slowRequest}
            buttonStyle="secondary"
            isLoading={busy}
            isDisabled={!/^\d+(\.\d{1,2})?$/.test(slow) || Number(slow) <= 0}
            onClick={() => void flow.requestExit(slow)}
            testId="card-withdraw-request"
          />
        </>
      )}
      {ui.done === "withdrawn" && <p>{copy.withdraw.fastDone}</p>}
      {ui.done === "exitRequested" && <p>{copy.withdraw.slowSent}</p>}
      {ui.done === "exitCompleted" && <p>{copy.withdraw.slowCompleted}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
    </div>
  )
}
