import { FactBox, PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import { useSession } from "../../../session/session"
import { HoldingLineRow } from "../HoldingLineRow/HoldingLineRow"
import { holdingSync } from "@obsidion/wallet-features/flows/savings/holdingSync"
import { moveLine, moveNowEta, selectHoldingRows, selectVaultSwappable } from "@obsidion/front-core"
import type { HoldingWords } from "../../../config/env"
import { etaPhrase } from "@obsidion/wallet-features/savings/savingsEta"
import { useSavingsMoveTiming } from "@obsidion/wallet-features/flows/savings/useSavingsMoveTiming"
import copy from "@obsidion/wallet-features/savings/VaultDetails/VaultDetails.copy"
import styles from "./VaultDetails.module.css"

/** The profile's facts about a line; how long a move back takes, once timed. */
function facts(words: HoldingWords, eta: string | undefined) {
  return [
    { label: copy.fact.yieldFrom, value: words.yieldFrom },
    {
      label: copy.fact.moveBack,
      value: eta ? fmt(copy.moveBack, { when: words.moveBack, eta }) : words.moveBack,
    },
    { label: copy.fact.risk, value: words.risk },
  ]
}

/** A Savings line's details, and the moves into and out of it. Empty once the line is gone. */
export function VaultDetails({
  holdingId,
  onAdd,
  onMoveOut,
  onClose,
  vaultSwapping,
}: {
  holdingId: string
  vaultSwapping: ReadonlyMap<string, bigint>
  onAdd: () => void
  onMoveOut: () => void
  onClose: () => void
}) {
  const session = useSession()
  const { savingsLine, device, page, vaultSwapTargets } = session
  const savings = useStore(savingsLine)
  const hidden = useStore(device, (s) => s.hideBalances)
  const balance = useStore(session.balances.view)
  const now = useStore(page.wallClock)
  const timing = useSavingsMoveTiming(session)
  const vaultSwappable = useStore(vaultSwapTargets, (targets) =>
    selectVaultSwappable(savings, targets, holdingId),
  )
  const row = selectHoldingRows(savings, page.config.holdingCopy, vaultSwapping).find(
    (r) => r.id === holdingId,
  )
  if (!row) return null
  const takesIn = moveLine(savings, "in", holdingId) !== undefined
  const takesOut = moveLine(savings, "out", holdingId) !== undefined
  const eta = timing && moveNowEta(timing, now)
  const line = (
    <HoldingLineRow row={row} hidden={hidden} sync={holdingSync(savings, holdingId, balance)} />
  )
  return (
    <Modal
      variant="bare"
      label={copy.title}
      className={`ww-deposit-warning ${styles.sheet}`}
      step="vault"
      onClose={onClose}
    >
      <SheetHeader title={copy.title} onClose={onClose} closeLabel={copy.close} />
      {row.words ? (
        <FactBox
          layout="columns"
          head={line}
          facts={facts(row.words, eta && etaPhrase(eta.seconds))}
        />
      ) : (
        line
      )}
      <div className={styles.actions} data-testid="vault-details">
        {takesIn && (
          <PrimaryGradientButton
            title={copy.add}
            testId="vault-details-add"
            onClick={onAdd}
            style={{ height: 48 }}
          />
        )}
        {takesOut && (
          <PrimaryGradientButton
            title={vaultSwappable ? copy.move : copy.out}
            buttonStyle="secondary"
            testId="vault-details-out"
            isDisabled={!row.held}
            onClick={onMoveOut}
            style={{ height: 48 }}
          />
        )}
      </div>
    </Modal>
  )
}
