/** Fund a new red envelope from the account's balance, then share its link. */
import { useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { exceedsBalance, parseEscrowAmount } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { MAX_MESSAGE_BYTES } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetShell,
  CopyableLinkRow,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { decimalInput, fixedCents, parseAmount } from "../../../ui/format"
import { useBack, useLinkSharing } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { EnvelopeIcon } from "../EnvelopeIcon/EnvelopeIcon"
import { CENT, envelopeAmount } from "../redEnvelope"
import copy from "./NewEnvelopeScreen.copy"
import styles from "./NewEnvelopeScreen.module.css"
import { openNewEnvelopeFlow } from "./newEnvelopeFlow"

/** The most shares one envelope splits into, as this screen offers. */
const MAX_SHARES = 100

/** How long an envelope takes claims, s; a day unless the sender picks another. */
const EXPIRIES = [
  { seconds: 3_600, label: copy.expiry.hour },
  { seconds: 86_400, label: copy.expiry.day },
  { seconds: 259_200, label: copy.expiry.days },
  { seconds: 604_800, label: copy.expiry.week },
] as const
const DEFAULT_TTL = 86_400

const atomic = (amount: string) => parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic
const bytesOf = (text: string) => new TextEncoder().encode(text).length
const expiryLabel = (seconds: number) =>
  EXPIRIES.find((e) => e.seconds === seconds)?.label ?? copy.expiry.day

const icon = <EnvelopeIcon />

function OpenedSheet({ url, onClose }: { url: string; onClose: () => void }) {
  const sharing = useLinkSharing(url, copy.shareTitle, copy.shareText)
  return (
    <Modal variant="bare" label={copy.openedTitle} className="ww-pay" onClose={onClose}>
      <PayModalChrome title={copy.openedTitle} subtitle="" onClose={onClose} avatar={icon} />
      <div className={styles.opened} data-testid="envelope-opened">
        <p className={styles.note}>{copy.openedNote}</p>
        <CopyableLinkRow
          className={styles.link}
          url={url.replace(/^https?:\/\//, "")}
          copied={sharing.copied}
          onCopy={() => void sharing.copy()}
        />
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.share}
            leadingIcon="share"
            testId="envelope-new-share"
            onClick={() => void sharing.share()}
          />
          <PrimaryGradientButton
            title={sharing.copied ? copy.copied : copy.copy}
            buttonStyle="secondary"
            onClick={() => void sharing.copy()}
          />
        </div>
      </div>
    </Modal>
  )
}

export function NewEnvelopeScreen() {
  const back = useBack("/games")
  const session = useSession()
  const flow = useScreenFlow({}, () => openNewEnvelopeFlow(session))
  const s = useStore(flow.state)
  const balance = useStore(session.balances.view)
  const [total, setTotal] = useState("8.88")
  const [shares, setShares] = useState("8")
  const [message, setMessage] = useState("")
  const [ttl, setTtl] = useState<number>(DEFAULT_TTL)

  if (s.opened) return <OpenedSheet url={s.opened} onClose={back} />

  if (s.confirming) {
    const terms = s.confirming
    return (
      <Modal variant="bare" label={copy.confirmTitle} onClose={s.opening ? undefined : flow.back}>
        <ConfirmationSheetShell
          title={copy.confirmTitle}
          onClose={s.opening ? undefined : flow.back}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.openFor, { amount: envelopeAmount(terms.total) })}
              isLoading={s.opening}
              onClick={() => void flow.open()}
              testId="envelope-new-confirm"
            />
          }
        >
          <div className={styles.rows}>
            <ConfirmationSheetDetailRow label={copy.rows.total} value={envelopeAmount(terms.total)} />
            <ConfirmationSheetDetailRow label={copy.rows.shares} value={String(terms.shares)} />
            <ConfirmationSheetDetailRow
              label={copy.rows.each}
              value={terms.shares === 1 ? copy.rows.whole : copy.rows.random}
            />
            {terms.message && (
              <ConfirmationSheetDetailRow label={copy.rows.message} value={terms.message} />
            )}
            <ConfirmationSheetDetailRow
              label={copy.rows.closes}
              value={fmt(copy.rows.in, { time: expiryLabel(terms.ttlSeconds) })}
            />
          </div>
          {s.error && <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>}
        </ConfirmationSheetShell>
      </Modal>
    )
  }

  const totalValue = parseAmount(total)
  const totalOk = Number.isFinite(totalValue) && totalValue > 0
  const funds = totalOk ? atomic(total) : 0n
  const wholeCents = funds % CENT === 0n
  const count = /^\d+$/.test(shares) ? Number(shares) : NaN
  const sharesOk = Number.isInteger(count) && count >= 1 && count <= MAX_SHARES
  const coversShares = !sharesOk || funds >= BigInt(count) * CENT
  const bytes = bytesOf(message)
  const messageOk = bytes <= MAX_MESSAGE_BYTES
  const overspent = totalOk && exceedsBalance(balance, funds)
  const canOpen =
    balance.readThisSession &&
    totalOk &&
    wholeCents &&
    sharesOk &&
    coversShares &&
    messageOk &&
    !overspent
  const confirm = () =>
    canOpen &&
    flow.confirm({ total: funds, shares: count, message: message.trim(), ttlSeconds: ttl })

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
            label={copy.total}
            inputMode="decimal"
            value={total}
            onChange={(v) => setTotal(decimalInput(v))}
            onSubmit={confirm}
            error={
              overspent
                ? copy.overspent
                : total && !totalOk
                ? copy.totalTooSmall
                : totalOk && !wholeCents
                ? copy.wholeCents
                : undefined
            }
          />
        </div>
        <TextField
          label={copy.shares}
          inputMode="numeric"
          value={shares}
          onChange={(v) => setShares(v.replace(/\D/g, "").slice(0, 3))}
          onSubmit={confirm}
          error={
            shares && !sharesOk
              ? fmt(copy.sharesRange, { max: String(MAX_SHARES) })
              : !coversShares
              ? copy.centEach
              : undefined
          }
        />
        <TextField
          label={copy.message}
          placeholder={copy.messagePlaceholder}
          value={message}
          onChange={setMessage}
          onSubmit={confirm}
          error={messageOk ? undefined : copy.messageTooLong}
          trailing={
            <span className={styles.bytes}>{String(MAX_MESSAGE_BYTES - bytes)}</span>
          }
        />
        <div className={styles.expiry} role="radiogroup" aria-label={copy.closesIn}>
          <span className={styles.expiryLabel}>{copy.closesIn}</span>
          <div className={styles.chips}>
            {EXPIRIES.map((e) => (
              <button
                key={e.seconds}
                type="button"
                role="radio"
                aria-checked={ttl === e.seconds}
                className={`zkm-btn-reset ${styles.chip} ${ttl === e.seconds ? styles.chipOn : ""}`}
                onClick={() => setTtl(e.seconds)}
              >
                {e.label}
              </button>
            ))}
          </div>
        </div>
        {sharesOk && totalOk && wholeCents && coversShares && (
          <span className={styles.summary}>
            {fmt(count === 1 ? copy.splitOne : copy.split, {
              shares: String(count),
              amount: envelopeAmount(funds),
            })}
          </span>
        )}
        <PrimaryGradientButton
          title={copy.open}
          isDisabled={!canOpen}
          onClick={confirm}
          testId="envelope-new-open"
        />
      </div>
    </Modal>
  )
}
