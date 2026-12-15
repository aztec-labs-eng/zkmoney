import { useState } from "react"
import { PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { VaultView } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

const CHANGE_DELAY = "6 hours"

/** The caps: shown as they are, with a pending change until it applies. */
export function CapsPanel({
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
  const plain = (base: string | undefined) =>
    base === undefined ? "" : usdAtomicFloor(BigInt(base), decimals).replace(/[$,]/g, "")
  const [perTxn, setPerTxn] = useState(plain(vault?.caps.perTxn))
  const [perDay, setPerDay] = useState(plain(vault?.caps.perDay))
  const valid = [perTxn, perDay].every((v) => /^\d+(\.\d{1,2})?$/.test(v) && Number(v) > 0)
  const pending = vault?.caps.pending
  return (
    <div className={styles.stack} data-testid="card-caps">
      <PanelHeader title={copy.caps.title} onBack={onClose} />
      <p className={styles.muted}>{fmt(copy.caps.note, { delay: CHANGE_DELAY })}</p>
      <TextField label={copy.caps.perTxn} inputMode="decimal" value={perTxn} onChange={setPerTxn} />
      <TextField label={copy.caps.perDay} inputMode="decimal" value={perDay} onChange={setPerDay} />
      {pending && (
        <p className={styles.muted}>
          {fmt(copy.caps.pending, {
            perTxn: usdAtomicFloor(BigInt(pending.perTxn), decimals),
            perDay: usdAtomicFloor(BigInt(pending.perDay), decimals),
            time: `${formatDateLabel(pending.appliesAt * 1000, page.now())} ${formatTimeLabel(
              pending.appliesAt * 1000,
            )}`,
          })}
        </p>
      )}
      <p className={styles.muted}>{copy.caps.ceiling}</p>
      {!valid && (perTxn || perDay) && <p className={styles.error}>{copy.caps.invalid}</p>}
      {ui.done === "capsSaved" && <p>{fmt(copy.caps.saved, { time: CHANGE_DELAY })}</p>}
      {ui.error !== undefined && (
        <p className={styles.error} role="alert">
          {errorMessage(ui.error)}
        </p>
      )}
      <PrimaryGradientButton
        title={copy.caps.save}
        isLoading={ui.busy === "caps"}
        isDisabled={!valid}
        onClick={() => void flow.saveCaps(perTxn, perDay)}
        testId="card-caps-save"
      />
    </div>
  )
}
