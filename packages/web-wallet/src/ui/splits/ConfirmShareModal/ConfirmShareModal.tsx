import { DetailRows, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import type { PayMethod } from "@obsidion/front-core"
import { payWayAccount, payWayInline } from "@obsidion/wallet-features/flows/payDetails/payWays"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmtNodes } from "../../../lib/fmt"
import { Modal } from "../../parts/Modal"
import styles from "./ConfirmShareModal.module.css"

/** Did a payment made another way arrive? Yes marks the share paid and tells everyone with the link. */
export function ConfirmShareModal({
  name,
  amount,
  method,
  busy,
  failure,
  onConfirm,
  onClose,
}: {
  name: string
  amount: string
  /** The way the payer said they paid with, while it is still saved. */
  method?: PayMethod
  busy: boolean
  /** Why the last confirm failed, in words. */
  failure?: string
  onConfirm: () => void
  onClose: () => void
}) {
  const title = copy.confirmTitle
  const sent = <b>{amount}</b>
  return (
    <Modal variant="bare" label={title} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{title}</span>
        <TopNavIconButton variant="sheet" icon="x" ariaLabel={copy.close} onClick={onClose} />
      </div>
      <div className={styles.body}>
        <p className={styles.text}>
          {!method
            ? fmtNodes(copy.confirmBodyAnotherWay, { name, amount: sent })
            : method.kind === "bank"
            ? fmtNodes(copy.confirmBody, { name, amount: sent, method: payWayInline(method) })
            : fmtNodes(copy.confirmBodyApp, { name, amount: sent, method: payWayInline(method) })}
        </p>
        <DetailRows
          rows={[
            { label: copy.from, value: name },
            { label: copy.amount, value: amount },
            ...(method ? [{ label: copy.paidInto, value: payWayAccount(method) }] : []),
          ]}
        />
        {failure && <span className="ww-receive__error">{failure}</span>}
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.notYet}
            buttonStyle="secondary"
            isDisabled={busy}
            onClick={onClose}
          />
          <PrimaryGradientButton title={copy.yesArrived} isLoading={busy} onClick={onConfirm} />
        </div>
      </div>
    </Modal>
  )
}
