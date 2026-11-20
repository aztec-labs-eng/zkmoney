/** Open a new Long shot game from the account's balance, then share its link. */
import { useState } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { exceedsBalance, parseEscrowAmount } from "@obsidion/front-core"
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
import { decimalInput, fixedCents, multipleFigure, parseAmount } from "../../../ui/format"
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { copyDoublerLink, shareDoublerLink } from "../../doubler/doublerShare"
import { longestShot, longShotAmount } from "../longShot"
import copy from "./NewLongShotScreen.copy"
import styles from "./NewLongShotScreen.module.css"
import { openNewLongShotFlow } from "./newLongShotFlow"

/** A positive amount in atomic units; 0n for empty or zero. */
function atomicOf(amount: string): bigint {
  const value = parseAmount(amount)
  return Number.isFinite(value) && value > 0
    ? parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic
    : 0n
}

/** Quick reserve sizes, as a count of extra pots held behind the live pot. */
const RESERVE_POTS = [0, 1, 4, 9] as const

const icon = (
  <span className="ww-send-option__icon">
    <Icon name="diamond" size={24} color="#fff" />
  </span>
)

export function NewLongShotScreen() {
  const back = useBack("/games")
  const session = useSession()
  const flow = useScreenFlow({}, () => openNewLongShotFlow(session))
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const [pot, setPot] = useState("100")
  const [reserveText, setReserveText] = useState("0")
  const [minStake, setMinStake] = useState("0.01")
  const [fee, setFee] = useState("5")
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
              testId="longshot-share"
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
    const reserve = game.treasury > game.seed ? game.treasury - game.seed : 0n
    return (
      <Modal variant="bare" label={copy.confirmTitle} onClose={s.opening ? undefined : flow.back}>
        <ConfirmationSheetShell
          title={copy.confirmTitle}
          onClose={s.opening ? undefined : flow.back}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.openFor, { amount: longShotAmount(game.treasury) })}
              isLoading={s.opening}
              onClick={() => void flow.open()}
              testId="longshot-open"
            />
          }
        >
          <div className={styles.rows}>
            <ConfirmationSheetDetailRow label={copy.rows.pot} value={longShotAmount(game.seed)} />
            <ConfirmationSheetDetailRow label={copy.rows.reserve} value={longShotAmount(reserve)} />
            <ConfirmationSheetDetailRow
              label={copy.rows.total}
              value={longShotAmount(game.treasury)}
            />
            <ConfirmationSheetDetailRow
              label={copy.rows.minStake}
              value={longShotAmount(game.minStake)}
            />
            <ConfirmationSheetDetailRow
              label={copy.rows.longest}
              value={multipleFigure(Math.floor(longestShot(game.seed, game)))}
            />
            <ConfirmationSheetDetailRow
              label={copy.rows.fee}
              value={`${Number(game.feeBps) / 100}${copy.percent}`}
            />
          </div>
          {s.error && <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>}
        </ConfirmationSheetShell>
      </Modal>
    )
  }

  const seed = atomicOf(pot)
  const reserve = atomicOf(reserveText)
  const totalDeposit = seed + reserve
  const smallest = atomicOf(minStake)
  const feeValue = parseAmount(fee)
  const feeOk = Number.isFinite(feeValue) && feeValue >= 0 && feeValue <= 100
  const stakeOk = smallest > 0n && seed > 0n && smallest <= seed
  const overspent = totalDeposit > 0n && exceedsBalance(balance, totalDeposit)
  const canOpen = balance.readThisSession && seed > 0n && stakeOk && feeOk && !overspent
  const refills = seed > 0n ? reserve / seed : 0n
  const confirm = () =>
    canOpen &&
    flow.confirm({
      seed,
      minStake: smallest,
      feeBps: BigInt(Math.round(feeValue * 100)),
      treasury: totalDeposit,
    })

  const reserveSummary =
    seed === 0n
      ? undefined
      : reserve === 0n
      ? fmt(copy.singlePot, { pot: longShotAmount(seed) })
      : refills === 1n
      ? fmt(copy.withReserveOne, {
          pot: longShotAmount(seed),
          reserve: longShotAmount(reserve),
          total: longShotAmount(totalDeposit),
        })
      : refills > 1n
      ? fmt(copy.withReserve, {
          pot: longShotAmount(seed),
          reserve: longShotAmount(reserve),
          total: longShotAmount(totalDeposit),
          refills: String(refills),
        })
      : fmt(copy.withReservePartial, {
          pot: longShotAmount(seed),
          reserve: longShotAmount(reserve),
          total: longShotAmount(totalDeposit),
        })

  const ctaTitle =
    seed === 0n
      ? copy.open
      : reserve === 0n
      ? fmt(copy.openPot, { pot: longShotAmount(seed) })
      : fmt(copy.openTotal, { total: longShotAmount(totalDeposit) })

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
            label={copy.pot}
            inputMode="decimal"
            value={pot}
            onChange={(v) => setPot(decimalInput(v))}
            onSubmit={confirm}
            error={
              pot && seed === 0n
                ? copy.potTooSmall
                : overspent && reserve === 0n
                ? fmt(copy.overspent, { total: longShotAmount(totalDeposit) })
                : undefined
            }
          />
        </div>
        <TextField
          label={copy.reserve}
          inputMode="decimal"
          value={reserveText}
          onChange={(v) => setReserveText(decimalInput(v))}
          onSubmit={confirm}
          error={
            overspent && reserve > 0n
              ? fmt(copy.overspent, { total: longShotAmount(totalDeposit) })
              : undefined
          }
        />
        {seed > 0n && (
          <div className={styles.chips}>
            {RESERVE_POTS.map((count) => {
              const target = seed * BigInt(count)
              const selected = reserve === target
              return (
                <button
                  key={count}
                  type="button"
                  className={[
                    "zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat zkm-pressable",
                    selected ? "zkm-amount-chip--selected" : "",
                  ].join(" ")}
                  aria-pressed={selected}
                  onClick={() =>
                    setReserveText(count === 0 ? "0" : formatUnits(target, DEFAULT_DECIMALS))
                  }
                >
                  {count === 0
                    ? copy.reserveNone
                    : count === 1
                    ? copy.reserveOne
                    : fmt(copy.reserveMore, { count: String(count) })}
                </button>
              )
            })}
          </div>
        )}
        {reserveSummary && <span className={styles.summary}>{reserveSummary}</span>}
        <TextField
          label={copy.minStake}
          inputMode="decimal"
          value={minStake}
          onChange={(v) => setMinStake(decimalInput(v))}
          onSubmit={confirm}
          error={
            minStake && smallest === 0n
              ? copy.stakeTooSmall
              : seed > 0n && smallest > seed
              ? copy.stakeTooBig
              : undefined
          }
        />
        {stakeOk && (
          <span className={styles.summary} data-testid="longshot-new-longest">
            {fmt(copy.longest, {
              multiple: multipleFigure(Math.floor(longestShot(seed, { minStake: smallest }))),
              stake: longShotAmount(smallest),
              pot: longShotAmount(seed),
            })}
          </span>
        )}
        <TextField
          label={copy.fee}
          inputMode="decimal"
          value={fee}
          onChange={(v) => setFee(decimalInput(v))}
          onSubmit={confirm}
          error={fee && !feeOk ? copy.feeTooHigh : undefined}
          trailing={<span className={styles.percent}>{copy.percent}</span>}
        />
        <PrimaryGradientButton
          title={ctaTitle}
          isDisabled={!canOpen}
          onClick={confirm}
          testId="longshot-new-open"
        />
      </div>
    </Modal>
  )
}
