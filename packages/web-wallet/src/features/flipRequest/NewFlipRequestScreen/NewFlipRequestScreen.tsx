/** Open a payment request the payer may flip for, double or nothing, then share its link. */
import { useState } from "react"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { parseEscrowAmount } from "@obsidion/front-core"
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
import { useBack } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { PayModalChrome } from "../../../ui/PayModalChrome"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { doublerAmount } from "../../doubler/doubler"
import { copyDoublerLink, shareDoublerLink } from "../../doubler/doublerShare"
import copy from "./NewFlipRequestScreen.copy"
import styles from "./NewFlipRequestScreen.module.css"
import { openNewFlipRequestFlow } from "./newFlipRequestFlow"

const icon = (
  <span className="ww-send-option__icon">
    <Icon name="arrow-down" size={24} color="#fff" />
  </span>
)

export function NewFlipRequestScreen() {
  const back = useBack("/games")
  const session = useSession()
  const flow = useScreenFlow({}, () => openNewFlipRequestFlow(session))
  const s = useStore(flow.state)
  const [amount, setAmount] = useState("20")
  const [note, setNote] = useState("")
  const [copied, setCopied] = useState(false)

  if (s.opened) {
    const url = s.opened
    const asked = s.confirming?.amount ?? 0n
    const terms = { amount: doublerAmount(asked), double: doublerAmount(asked * 2n) }
    return (
      <Modal variant="bare" label={copy.openedTitle} className="ww-pay" onClose={back}>
        <PayModalChrome title={copy.openedTitle} subtitle="" onClose={back} avatar={icon} />
        <div className={styles.opened}>
          <p className={styles.note}>{fmt(copy.openedNote, terms)}</p>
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
              testId="flip-request-share"
              onClick={() =>
                void shareDoublerLink({
                  title: copy.shareTitle,
                  text: fmt(copy.shareText, terms),
                  url,
                })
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
    const asked = s.confirming.amount
    const double = doublerAmount(asked * 2n)
    return (
      <Modal variant="bare" label={copy.confirmTitle} onClose={s.opening ? undefined : flow.back}>
        <ConfirmationSheetShell
          title={copy.confirmTitle}
          onClose={s.opening ? undefined : flow.back}
          primaryAction={
            <PrimaryGradientButton
              title={fmt(copy.openFor, { amount: doublerAmount(asked) })}
              isLoading={s.opening}
              onClick={() => void flow.open()}
              testId="flip-request-open"
            />
          }
        >
          <div className={styles.rows}>
            <ConfirmationSheetDetailRow label={copy.rows.amount} value={doublerAmount(asked)} />
            <ConfirmationSheetDetailRow
              label={copy.rows.heads}
              value={fmt(copy.headsValue, { double })}
            />
            <ConfirmationSheetDetailRow label={copy.rows.tails} value={copy.tailsValue} />
          </div>
          {s.error && <div className={styles.error}>{errorMessage(new WalletError(s.error))}</div>}
        </ConfirmationSheetShell>
      </Modal>
    )
  }

  const value = parseAmount(amount)
  const amountOk = Number.isFinite(value) && value > 0
  const asked = amountOk ? parseEscrowAmount(amount, DEFAULT_DECIMALS).atomic : 0n
  const confirm = () =>
    amountOk && asked > 0n && flow.confirm({ amountInput: amount, noteInput: note, amount: asked })

  return (
    <Modal variant="bare" label={copy.title} className="ww-pay" onClose={back}>
      <PayModalChrome title={copy.title} subtitle={copy.subtitle} onClose={back} avatar={icon} />
      <div className="ww-pay__form">
        <TextField
          label={copy.amount}
          inputMode="decimal"
          value={amount}
          onChange={(v) => setAmount(decimalInput(v))}
          onSubmit={confirm}
          error={amount && !amountOk ? copy.amountTooSmall : undefined}
        />
        <TextField label={copy.note} value={note} onChange={setNote} onSubmit={confirm} />
        {amountOk && (
          <span className={styles.summary}>
            {fmt(copy.explainer, {
              amount: doublerAmount(asked),
              double: doublerAmount(asked * 2n),
            })}
          </span>
        )}
        <PrimaryGradientButton
          title={copy.next}
          isDisabled={!amountOk}
          onClick={confirm}
          testId="flip-request-new-next"
        />
      </div>
    </Modal>
  )
}
