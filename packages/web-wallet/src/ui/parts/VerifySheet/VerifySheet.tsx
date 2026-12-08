import {
  GradientSpinner,
  Icon,
  PrimaryGradientButton,
  SheetLink,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import type { VerifyPorts } from "@obsidion/wallet-features/flows/verified/verifyTypes"
import { openVerifyFlow } from "@obsidion/wallet-features/flows/verified/verifyFlow"
import copy from "@obsidion/wallet-features/verified/verified.copy"
import { errorMessage } from "../../../errors/catalog"
import { Modal } from "../Modal"
import { StyledQr } from "../StyledQr"
import { useScreenFlow } from "../useScreenFlow"
import { TabLine } from "../../operations/TabLine"
import styles from "./VerifySheet.module.css"

/** The zkPassport scan that gives the account its credential, from the request to its `issue`. */
export function VerifySheet<Proof>({
  ports,
  onClose,
}: {
  ports: VerifyPorts<Proof>
  onClose: () => void
}) {
  const flow = useScreenFlow({ ports }, (latest) => openVerifyFlow(latest().ports))
  const step = useStore(flow.state)
  return (
    <Modal variant="bare" label={copy.verify.title} onClose={onClose}>
      <div className={styles.head}>
        <span className="zkm-type-title-sm">{copy.verify.title}</span>
        <TopNavIconButton icon="x" ariaLabel={copy.verify.close} onClick={onClose} />
      </div>
      <div className={styles.body} data-testid="verify-sheet" data-step={step.kind}>
        {(step.kind === "idle" || step.kind === "requesting" || step.kind === "scan") && (
          <p className={styles.intro}>{copy.verify.intro}</p>
        )}
        {(step.kind === "idle" || step.kind === "requesting") && (
          <Working line={copy.verify.opening} />
        )}
        {step.kind === "scan" && (
          <>
            <span className={styles.qr}>
              <StyledQr value={step.url} size={208} label={copy.verify.codeLabel} />
            </span>
            <SheetLink label={copy.verify.openOnPhone} href={step.url} />
          </>
        )}
        {step.kind === "phone" && <Working line={copy.verify.phone[step.stage]} />}
        {step.kind === "issuing" && (
          <>
            <Working line={copy.verify.issuing} />
            <TabLine operationId={step.operationId} />
          </>
        )}
        {step.kind === "done" && (
          <>
            <Icon name="check" size={32} />
            <span className={styles.line}>{copy.verify.done}</span>
            <p className={styles.intro}>{copy.verify.doneNote}</p>
            <PrimaryGradientButton title={copy.verify.finish} onClick={onClose} />
          </>
        )}
        {step.kind === "failed" && (
          <>
            <p className="ww-invite__error" role="alert">
              {errorMessage(new WalletError(step.code))}
            </p>
            <PrimaryGradientButton title={copy.verify.retry} onClick={flow.retry} />
          </>
        )}
      </div>
    </Modal>
  )
}

function Working({ line }: { line: string }) {
  return (
    <div className="ww-pay__working">
      <GradientSpinner size={32} />
      <span className="ww-pay__stage">{line}</span>
    </div>
  )
}
