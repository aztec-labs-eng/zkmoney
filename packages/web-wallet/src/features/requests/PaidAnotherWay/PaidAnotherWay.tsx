import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import copy from "./PaidAnotherWay.copy"
import styles from "./PaidAnotherWay.module.css"

type Step = "ask" | "sending" | "told" | "failed"

/**
 * Asks the payer to tell the requester they paid another way, then says it went out. A claim that
 * did not reach the requester can be sent again.
 */
export function PaidAnotherWay({
  tag,
  onTell,
  onBack,
  onDone,
}: {
  /** The requester. */
  tag: string
  /** Sends the claim; rejects when it did not reach the requester. */
  onTell: () => Promise<void>
  onBack?: () => void
  onDone: () => void
}) {
  const [step, setStep] = useState<Step>("ask")
  const tell = async () => {
    setStep("sending")
    try {
      await onTell()
      setStep("told")
    } catch (e) {
      console.warn("[requests] paid another way not sent:", e)
      setStep("failed")
    }
  }
  if (step === "told") {
    return (
      <div className={styles.body} data-testid="paid-another-way-told">
        <p className={styles.line}>{fmt(copy.told, { tag })}</p>
        <PrimaryGradientButton title={copy.done} onClick={onDone} />
      </div>
    )
  }
  return (
    <div className={styles.body} data-testid="paid-another-way">
      <p className={styles.line}>{fmt(copy.ask, { tag })}</p>
      <p className={styles.hint}>{copy.hint}</p>
      {step === "failed" && (
        <p className={styles.error} role="alert">
          {fmt(copy.failed, { tag })}
        </p>
      )}
      <PrimaryGradientButton
        title={fmt(copy.tell, { tag })}
        isLoading={step === "sending"}
        onClick={() => void tell()}
      />
      {onBack && (
        <PrimaryGradientButton
          title={copy.back}
          buttonStyle="secondary"
          isDisabled={step === "sending"}
          onClick={onBack}
        />
      )}
    </div>
  )
}
