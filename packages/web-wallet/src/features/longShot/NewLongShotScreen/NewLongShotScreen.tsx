/** Open a new Long shot game from the account's balance, then share its link. */
import { useState } from "react"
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

/** A positive amount in atomic units; 0n for anything else. */
function atomicOf(amount: string): bigint {
  const value = parseAmount(amount)
  return Number.isFinite(value) && value > 0
    ? parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic
    : 0n
}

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
  const [pot, setPot] = useState("10")
  const [minStake, setMinStake] = useState("0.01")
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
            <ConfirmationSheetDetailRow
              label={copy.rows.treasury}
              value={longShotAmount(game.treasury)}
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

  const seed = atomicOf(pot)
  const smallest = atomicOf(minStake)
  const feeValue = parseAmount(fee)
  const funds = atomicOf(treasury)
  const feeOk = Number.isFinite(feeValue) && feeValue >= 0 && feeValue <= 100
  const stakeOk = smallest > 0n && seed > 0n && smallest <= seed
  const treasuryOk = seed > 0n && funds >= seed
  const overspent = treasuryOk && exceedsBalance(balance, funds)
  const canOpen =
    balance.readThisSession && seed > 0n && stakeOk && feeOk && treasuryOk && !overspent
  const pots = treasuryOk ? funds / seed : 0n
  const confirm = () =>
    canOpen &&
    flow.confirm({
      seed,
      minStake: smallest,
      feeBps: BigInt(Math.round(feeValue * 100)),
      treasury: funds,
    })

  return (
    <Modal variant="bare" label={copy.title} className="ww-pay" onClose={back}>
      <PayModalChrome title={copy.title} subtitle={copy.subtitle} onClose={back} avatar={icon} />
      <div className="ww-pay__form">
        <TextField
          label={copy.pot}
          inputMode="decimal"
          value={pot}
          onChange={(v) => setPot(decimalInput(v))}
          onSubmit={confirm}
          error={pot && seed === 0n ? copy.potTooSmall : undefined}
        />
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
                : treasury && seed > 0n && !treasuryOk
                ? copy.treasuryTooSmall
                : undefined
            }
          />
        </div>
        {pots > 0n && (
          <span className={styles.summary}>
            {fmt(pots === 1n ? copy.seedsOne : copy.seeds, {
              count: String(pots),
              amount: longShotAmount(seed),
            })}
          </span>
        )}
        <PrimaryGradientButton
          title={copy.open}
          isDisabled={!canOpen}
          onClick={confirm}
          testId="longshot-new-open"
        />
      </div>
    </Modal>
  )
}
