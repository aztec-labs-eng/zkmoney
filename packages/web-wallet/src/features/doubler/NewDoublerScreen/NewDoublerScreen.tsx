/** Open a new doubler game from the account's balance, then share its link. */
import { useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { exceedsBalance, parseEscrowAmount } from "@obsidion/front-core"
import type { DoublerConfig } from "@obsidion/sdk"
import { useStore } from "@obsidion/front-core/react"
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  CopyableLinkRow,
  Icon,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { decimalInput, parseAmount } from "../../../ui/format"
import { fixedCents } from "@obsidion/wallet-features/money"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { doublerAmount } from "../doubler"
import sides from "../doubler.copy"
import { copyDoublerLink, shareDoublerLink } from "../doublerShare"
import copy from "./NewDoublerScreen.copy"
import styles from "./NewDoublerScreen.module.css"
import { openNewDoublerFlow } from "./newDoublerFlow"

const atomic = (amount: string) => parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic

const icon = (
  <span className="ww-send-option__icon">
    <Icon name="coins" size={24} color="#fff" />
  </span>
)

export function NewDoublerScreen() {
  const back = useBack("/games")
  const session = useSession()
  const flow = useScreenFlow({}, () => openNewDoublerFlow(session))
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const [variant, setVariant] = useState<DoublerConfig["variant"]>("pot")
  const [pot, setPot] = useState("10")
  const [fee, setFee] = useState("5")
  const [treasury, setTreasury] = useState("1000")
  const [copied, setCopied] = useState(false)

  if (s.opened) {
    const url = s.opened
    return (
      <Modal variant="bare" label={copy.openedTitle} className="ww-pay" onClose={back}>
        <PayModalChrome title={copy.openedTitle} subtitle="" onClose={back} avatar={icon} />
        <div className={styles.opened}>
          <p className={styles.note}>{copy.openedNote}</p>
          <CopyableLinkRow
            className={styles.link}
            url={url.replace(/^https?:\/\//, "")}
            copied={copied}
            onCopy={() => void copyDoublerLink(url).then(setCopied)}
          />
          <div className={styles.actions}>
            <PrimaryGradientButton
              title={copy.share}
              leadingIcon="share"
              testId="doubler-share"
              onClick={() =>
                void shareDoublerLink(
                  variant === "pot"
                    ? { title: copy.shareTitlePot, text: copy.shareTextPot, url }
                    : { title: copy.shareTitle, text: copy.shareText, url },
                )
              }
            />
            <PrimaryGradientButton
              title={copied ? copy.copied : copy.copy}
              buttonStyle="secondary"
              onClick={() => void copyDoublerLink(url).then(setCopied)}
            />
          </div>
        </div>
      </Modal>
    )
  }

  if (s.confirming) {
    const game = s.confirming
    return (
      <Modal variant="bare" label={copy.confirmTitle} onClose={s.opening ? undefined : flow.back}>
        <ConfirmationSheetShell
          title={copy.confirmTitle}
          onClose={s.opening ? undefined : flow.back}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.openFor, { amount: doublerAmount(game.treasury) })}
              isLoading={s.opening}
              onClick={() => void flow.open()}
              testId="doubler-open"
            />
          }
        >
          <div className={styles.rows}>
            <ConfirmationSheetDetailRow label={copy.rows.pot} value={doublerAmount(game.seed)} />
            <ConfirmationSheetDetailRow label={copy.rows.game} value={sides.names[game.variant]} />
            {game.variant === "classic" && (
              <ConfirmationSheetDetailRow
                label={copy.rows.fee}
                value={`${Number(game.feeBps ?? 0n) / 100}${copy.percent}`}
              />
            )}
            <ConfirmationSheetDetailRow
              label={copy.rows.treasury}
              value={doublerAmount(game.treasury)}
            />
            <ConfirmationSheetDetailRow
              label={copy.rows.pots}
              value={String(game.treasury / game.seed)}
            />
          </div>
          {s.error && <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>}
        </ConfirmationSheetShell>
      </Modal>
    )
  }

  const potValue = parseAmount(pot)
  const feeValue = parseAmount(fee)
  const treasuryValue = parseAmount(treasury)
  const potOk = Number.isFinite(potValue) && potValue > 0
  const feeOk = variant === "pot" || (Number.isFinite(feeValue) && feeValue >= 0 && feeValue <= 100)
  const seed = potOk ? atomic(pot) : 0n
  const funds = Number.isFinite(treasuryValue) ? atomic(treasury) : 0n
  const treasuryOk = potOk && funds >= seed
  const overspent = treasuryOk && exceedsBalance(balance, funds)
  const canOpen = balance.readThisSession && potOk && feeOk && treasuryOk && !overspent
  const pots = treasuryOk ? funds / seed : 0n
  const confirm = () =>
    canOpen &&
    flow.confirm(
      variant === "pot"
        ? { variant, seed, feeBps: 0n, treasury: funds }
        : { variant, seed, feeBps: BigInt(Math.round(feeValue * 100)), treasury: funds },
    )

  return (
    <Modal variant="bare" label={copy.title} className="ww-pay" onClose={back}>
      <PayModalChrome title={copy.title} subtitle={copy.subtitle} onClose={back} avatar={icon} />
      <div className="ww-pay__form">
        <div className={styles.variants} role="radiogroup" aria-label={copy.variantLabel}>
          {(["pot", "classic"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={v === variant}
              className={`zkm-btn-reset ${styles.variant}`}
              onClick={() => setVariant(v)}
              data-testid={`doubler-variant-${v}`}
            >
              <span className={styles.variantName}>{sides.names[v]}</span>
              <span className={styles.variantNote}>{copy.variantNotes[v]}</span>
            </button>
          ))}
        </div>
        <TextField
          label={copy.pot}
          inputMode="decimal"
          value={pot}
          onChange={(v) => setPot(decimalInput(v))}
          onSubmit={confirm}
          error={pot && !potOk ? copy.potTooSmall : undefined}
        />
        {variant === "classic" && (
          <TextField
            label={copy.fee}
            inputMode="decimal"
            value={fee}
            onChange={(v) => setFee(decimalInput(v))}
            onSubmit={confirm}
            error={fee && !feeOk ? copy.feeTooHigh : undefined}
            trailing={<span className={styles.percent}>{copy.percent}</span>}
          />
        )}
        <div className="ww-pay__field">
          <span className="ww-pay__available">
            {copy.available}{" "}
            <b className="ww-available" aria-busy={!balance.readThisSession}>
              ${fixedCents(balance.main && { ...balance.main, decimals: DEFAULT_DECIMALS })}
            </b>
          </span>
          <TextField
            label={copy.treasury}
            inputMode="decimal"
            value={treasury}
            onChange={(v) => setTreasury(decimalInput(v))}
            onSubmit={confirm}
            error={
              overspent
                ? copy.overspent
                : treasury && potOk && !treasuryOk
                ? copy.treasuryTooSmall
                : undefined
            }
          />
        </div>
        {pots > 0n && (
          <span className={styles.summary}>
            {fmt(
              variant === "pot"
                ? pots === 1n
                  ? copy.seedsOnePot
                  : copy.seedsPot
                : pots === 1n
                ? copy.seedsOne
                : copy.seeds,
              {
                count: String(pots),
                amount: doublerAmount(seed),
              },
            )}
          </span>
        )}
        <PrimaryGradientButton
          title={copy.open}
          isDisabled={!canOpen}
          onClick={confirm}
          testId="doubler-new-open"
        />
      </div>
    </Modal>
  )
}
