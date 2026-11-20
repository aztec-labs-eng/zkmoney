/** Open a new hot potato game, with an optional pot from the account's balance, then share its link. */
import { useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { exceedsBalance, parseEscrowAmount } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { MAX_FEE_BPS, MAX_STEP_BPS, MAX_TIMER, MIN_TIMER, nextPrice } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  CopyableLinkRow,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../../errors/catalog"
import { fmt } from "../../../../lib/fmt"
import { useSession } from "../../../../session/session"
import { decimalInput, fixedCents, parseAmount } from "../../../../ui/format"
import { useBack } from "../../../../ui/hooks"
import { Modal } from "../../../../ui/Modal"
import { PayModalChrome } from "../../../../ui/PayModalChrome"
import { useScreenFlow } from "../../../../ui/useScreenFlow"
import { doublerAmount } from "../../doubler"
import { copyDoublerLink, shareDoublerLink } from "../../doublerShare"
import { percentOf, timerLabel } from "../hotPotato"
import { PotatoIcon } from "../PotatoIcon/PotatoIcon"
import copy from "./NewHotPotatoScreen.copy"
import styles from "./NewHotPotatoScreen.module.css"
import { openNewHotPotatoFlow } from "./newHotPotatoFlow"

const atomic = (amount: string) => parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic
const bps = (percent: number) => BigInt(Math.round(percent * 100))

const icon = <PotatoIcon size={40} />

export function NewHotPotatoScreen() {
  const back = useBack("/games")
  const session = useSession()
  const flow = useScreenFlow({}, () => openNewHotPotatoFlow(session))
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const [seed, setSeed] = useState("10")
  const [price, setPrice] = useState("1")
  const [step, setStep] = useState("50")
  const [fee, setFee] = useState("5")
  const [minutes, setMinutes] = useState("10")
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
              testId="hot-potato-share"
              onClick={() =>
                void shareDoublerLink({ title: copy.shareTitle, text: copy.shareText, url })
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
              title={
                game.seed > 0n
                  ? fmt(copy.openFor, { amount: doublerAmount(game.seed) })
                  : copy.openFree
              }
              isLoading={s.opening}
              onClick={() => void flow.open()}
              testId="hot-potato-open"
            />
          }
        >
          <div className={styles.rows}>
            <ConfirmationSheetDetailRow label={copy.rows.seed} value={doublerAmount(game.seed)} />
            <ConfirmationSheetDetailRow label={copy.rows.price} value={doublerAmount(game.price)} />
            <ConfirmationSheetDetailRow
              label={copy.rows.step}
              value={`+${percentOf(game.stepBps)}`}
            />
            <ConfirmationSheetDetailRow label={copy.rows.fee} value={percentOf(game.feeBps)} />
            <ConfirmationSheetDetailRow label={copy.rows.timer} value={timerLabel(game.timer)} />
          </div>
          {s.error && (
            <div className={styles.error}>
              {s.error !== "unknown"
                ? errorMessage(new WalletError(s.error))
                : errorMessage(s.failure ?? new WalletError(s.error))}
            </div>
          )}
        </ConfirmationSheetShell>
      </Modal>
    )
  }

  const seedValue = seed === "" ? 0 : parseAmount(seed)
  const priceValue = parseAmount(price)
  const stepValue = parseAmount(step)
  const feeValue = parseAmount(fee)
  const minutesValue = parseAmount(minutes)
  const seedOk = Number.isFinite(seedValue) && seedValue >= 0
  const priceOk = Number.isFinite(priceValue) && priceValue > 0
  const stepOk =
    Number.isFinite(stepValue) && bps(stepValue) >= 0n && bps(stepValue) <= MAX_STEP_BPS
  const feeOk = Number.isFinite(feeValue) && bps(feeValue) >= 0n && bps(feeValue) <= MAX_FEE_BPS
  const timer = Number.isFinite(minutesValue) ? BigInt(Math.round(minutesValue * 60)) : 0n
  const timerOk = timer >= MIN_TIMER && timer <= MAX_TIMER
  const seedAtomic = seedOk && seed !== "" ? atomic(seed) : 0n
  const overspent = seedOk && exceedsBalance(balance, seedAtomic)
  const canOpen =
    balance.readThisSession && seedOk && priceOk && stepOk && feeOk && timerOk && !overspent
  const params = canOpen
    ? {
        seed: seedAtomic,
        price: atomic(price),
        stepBps: bps(stepValue),
        feeBps: bps(feeValue),
        timer,
      }
    : undefined
  const confirm = () => params && flow.confirm(params)
  const second = params ? nextPrice(params, params.price) : undefined
  const third = params && second !== undefined ? nextPrice(params, second) : undefined

  return (
    <Modal variant="bare" label={copy.title} className="ww-pay" onClose={back}>
      <PayModalChrome title={copy.title} subtitle={copy.subtitle} onClose={back} avatar={icon} />
      <div className="ww-pay__form">
        <div className="ww-pay__field">
          <span className="ww-pay__available">
            {copy.available}{" "}
            <b className="ww-available" aria-busy={!balance.readThisSession}>
              ${fixedCents(balance.main && { ...balance.main, decimals: DEFAULT_DECIMALS })}
            </b>
          </span>
          <TextField
            label={copy.seed}
            inputMode="decimal"
            value={seed}
            onChange={(v) => setSeed(decimalInput(v))}
            onSubmit={confirm}
            error={overspent ? copy.overspent : !seedOk ? copy.seedInvalid : undefined}
          />
        </div>
        <TextField
          label={copy.price}
          inputMode="decimal"
          value={price}
          onChange={(v) => setPrice(decimalInput(v))}
          onSubmit={confirm}
          error={price && !priceOk ? copy.priceTooSmall : undefined}
        />
        <TextField
          label={copy.step}
          inputMode="decimal"
          value={step}
          onChange={(v) => setStep(decimalInput(v))}
          onSubmit={confirm}
          error={step && !stepOk ? copy.stepTooHigh : undefined}
          trailing={<span className={styles.unit}>{copy.percent}</span>}
        />
        <TextField
          label={copy.fee}
          inputMode="decimal"
          value={fee}
          onChange={(v) => setFee(decimalInput(v))}
          onSubmit={confirm}
          error={fee && !feeOk ? copy.feeTooHigh : undefined}
          trailing={<span className={styles.unit}>{copy.percent}</span>}
        />
        <TextField
          label={copy.timer}
          inputMode="decimal"
          value={minutes}
          onChange={(v) => setMinutes(decimalInput(v))}
          onSubmit={confirm}
          error={minutes && !timerOk ? copy.timerOutOfRange : undefined}
          trailing={<span className={styles.unit}>{copy.minutes}</span>}
        />
        {params && second !== undefined && third !== undefined && (
          <span className={styles.summary}>
            {fmt(copy.summary, {
              first: doublerAmount(params.price),
              second: doublerAmount(second),
              third: doublerAmount(third),
              timer: timerLabel(params.timer),
            })}
          </span>
        )}
        <PrimaryGradientButton
          title={copy.open}
          isDisabled={!canOpen}
          onClick={confirm}
          testId="hot-potato-new-open"
        />
      </div>
    </Modal>
  )
}
