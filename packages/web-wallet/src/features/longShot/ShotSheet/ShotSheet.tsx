/** The shot's terms over the pot: the stake, the multiplier, the chance, and what a win pays. */
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import type { LongShotConfig } from "@obsidion/sdk"
import type { ErrorCode } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { Modal } from "../../../ui/Modal"
import { multipleFigure, oddsFigure } from "../../../ui/format"
import { chancePercent, longShotAmount, shotTerms } from "../longShot"
import { offerForPot } from "../LongShotScreen/longShotFlow"
import type { OfferedShot } from "../LongShotScreen/longShotTransition"
import { ShotDial } from "../ShotDial/ShotDial"
import copy from "./ShotSheet.copy"
import styles from "./ShotSheet.module.css"

export function ShotSheet({
  offered,
  config,
  paying,
  collecting,
  moved,
  error,
  onPlay,
  onAccept,
  onClose,
}: {
  offered: OfferedShot
  config: LongShotConfig
  paying: boolean
  /** This account's claim of its last win still runs; the bet waits for it. */
  collecting: boolean
  /** The pot moved under the sheet to this. */
  moved?: bigint
  error?: ErrorCode
  onPlay: () => void
  onAccept: () => void
  onClose: () => void
}) {
  if (moved !== undefined) {
    const next =
      moved > 0n ? offerForPot(moved, offered.stake, offered.multiple, config) : undefined
    const multiple = next ? multipleFigure(next.multiple) : ""
    const amount = next ? longShotAmount(next.stake) : ""
    return (
      <Modal variant="bare" label={copy.movedTitle} onClose={onClose}>
        <ConfirmationSheetShell
          title={copy.movedTitle}
          onClose={onClose}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.playMoved, { amount })}
              isDisabled={moved === 0n}
              onClick={onAccept}
              testId="longshot-accept"
            />
          }
        >
          <p className={styles.note}>
            {moved === 0n
              ? copy.movedGone
              : fmt(copy.movedNote, { pot: longShotAmount(moved), multiple, amount })}
          </p>
        </ConfirmationSheetShell>
      </Modal>
    )
  }
  const { pot, stake, prize } = offered
  const terms = shotTerms(pot, stake, prize, config)
  const multiple = multipleFigure(terms.multiple)
  const amount = longShotAmount(stake)
  return (
    <Modal variant="bare" label={copy.title} onClose={paying ? undefined : onClose}>
      <ConfirmationSheetShell
        title={copy.title}
        onClose={paying ? undefined : onClose}
        primaryAction={
          <PrimaryGradientButton
            title={collecting ? copy.collecting : fmt(copy.play, { amount, multiple })}
            isLoading={paying}
            isDisabled={collecting}
            onClick={onPlay}
            testId="longshot-confirm"
          />
        }
      >
        <div className={styles.dial}>
          <ShotDial chance={1 / terms.multiple} size={96} centerLabel={multiple} />
        </div>
        <div>
          <ConfirmationSheetDetailRow label={copy.odds} value={multiple} />
          <ConfirmationSheetDetailRow
            label={copy.chance}
            value={fmt(copy.chanceValue, {
              odds: oddsFigure(terms.multiple),
              percent: chancePercent(prize, stake),
            })}
          />
          <ConfirmationSheetDetailRow label={copy.stake} value={amount} />
          <ConfirmationSheetDetailRow label={copy.payout} value={longShotAmount(terms.payout)} />
          <ConfirmationSheetDetailRow label={copy.fee} value={longShotAmount(terms.fee)} />
        </div>
        {error && <div className={styles.error}>{errorMessage(new WalletError(error))}</div>}
      </ConfirmationSheetShell>
    </Modal>
  )
}
