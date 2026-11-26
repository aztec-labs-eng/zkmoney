/** Heads or tails, with the stake and the fee, over the pot. */
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import type { DoublerConfig } from "@obsidion/sdk"
import type { ErrorCode } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import { doublerAmount, winFee } from "../doubler"
import { DoublerCoin } from "../DoublerCoin/DoublerCoin"
import sides from "../doubler.copy"
import copy from "./SideSheet.copy"
import styles from "./SideSheet.module.css"

export function SideSheet({
  pot,
  heads,
  config,
  paying,
  collecting,
  moved,
  error,
  onPick,
  onPlay,
  onAccept,
  onClose,
}: {
  pot: bigint
  heads: boolean
  config: DoublerConfig
  paying: boolean
  /** This account's claim of its last win still runs; the flip waits for it. */
  collecting: boolean
  /** The pot moved under the sheet to this. */
  moved?: bigint
  error?: ErrorCode
  onPick: (heads: boolean) => void
  onPlay: () => void
  onAccept: () => void
  onClose: () => void
}) {
  const amount = doublerAmount(pot)
  if (moved !== undefined) {
    const next = doublerAmount(moved)
    return (
      <Modal variant="bare" label={copy.movedTitle} onClose={onClose}>
        <ConfirmationSheetShell
          title={copy.movedTitle}
          onClose={onClose}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.play, { amount: next })}
              isDisabled={moved === 0n}
              onClick={onAccept}
              testId="doubler-accept"
            />
          }
        >
          <p className={styles.note}>{fmt(copy.movedNote, { amount: next })}</p>
        </ConfirmationSheetShell>
      </Modal>
    )
  }
  const side = (heads ? sides.heads : sides.tails).toLowerCase()
  return (
    <Modal variant="bare" label={copy.title} onClose={paying ? undefined : onClose}>
      <ConfirmationSheetShell
        title={copy.title}
        onClose={paying ? undefined : onClose}
        primaryAction={
          <PrimaryGradientButton
            title={collecting ? copy.collecting : fmt(copy.flip, { side, amount })}
            isLoading={paying}
            isDisabled={collecting}
            onClick={onPlay}
            testId="doubler-confirm"
          />
        }
      >
        <div className={styles.sides}>
          {[true, false].map((h) => (
            <button
              key={String(h)}
              type="button"
              className={`zkm-btn-reset ${styles.side}`}
              aria-pressed={h === heads}
              disabled={paying}
              onClick={() => onPick(h)}
              data-testid={h ? "doubler-heads" : "doubler-tails"}
            >
              <DoublerCoin heads={h} size={88} />
              {h ? sides.heads : sides.tails}
            </button>
          ))}
        </div>
        <div>
          <ConfirmationSheetDetailRow label={copy.stake} value={amount} />
          {config.variant === "classic" && (
            <ConfirmationSheetDetailRow
              label={copy.fee}
              value={doublerAmount(winFee(pot, config))}
            />
          )}
        </div>
        {error && <div className={styles.error}>{errorMessage(new WalletError(error))}</div>}
      </ConfirmationSheetShell>
    </Modal>
  )
}
