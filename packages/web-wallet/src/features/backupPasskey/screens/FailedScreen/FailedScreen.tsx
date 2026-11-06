import { useRef, useState, type ReactNode } from "react"
import {
  FactBox,
  InfoBox,
  SheetShell,
  type SheetAction,
  type SheetShellProps,
} from "@obsidion/web-ds"
import { BackupPasskeyRefusedError } from "@obsidion/passkey-web"
import { useDomEffect } from "../../../../ui/useDomEffect"
import { failureLine } from "../../backupFailure"
import { LeftoverPasskeyError } from "../../backupPasskeyAdd"
import { attentionLine, panelCopy } from "../../backupPasskeyCopy"
import type { BackupScreen, BackupScreenProps } from "../../backupScreen"
import copy from "./FailedScreen.copy"
import styles from "./FailedScreen.module.css"
import { sendFailureReport } from "./failureReport"

type Report = "idle" | "sending" | "sent" | "unsent"

const REPORT_LABEL: Record<Report, string> = {
  idle: copy.failed.report,
  sending: copy.failed.sending,
  sent: copy.failed.sent,
  unsent: copy.failed.unsent,
}

/** The picker under an add that failed: its options and what it had picked. */
const placeUnder = (under?: BackupScreen) =>
  under?.id === "place" || under?.id === "keys" ? under.place : undefined

/**
 * C1, C2, C4, C5 and C8: what failed, what it charged, and the way on. A sheet raised over a step
 * mounts fresh, so it takes focus and is read out.
 */
export function FailedScreen({ screen, actions }: BackupScreenProps<"failed">) {
  const { failure, canCancel, busy, checking, inline } = screen
  const [report, setReport] = useState<Report>("idle")
  const sheet = useRef<HTMLDivElement>(null)
  useDomEffect(() => sheet.current?.focus(), [])

  const place = placeUnder(screen.under)
  const choice = place?.selected
  const cause = failure.error instanceof LeftoverPasskeyError ? failure.error.cause : failure.error
  const refusal = cause instanceof BackupPasskeyRefusedError ? cause : undefined
  const tryAgain: SheetAction = {
    label: panelCopy.tryAgain,
    onClick: () =>
      failure.step === "approve"
        ? actions.approve()
        : failure.step === "fund"
        ? actions.fund()
        : actions.add(choice),
    testId: "backup-failed-retry",
  }
  const otherPlace: SheetAction | undefined = place && {
    label: copy.otherPlace,
    onClick: () => {
      actions.dismiss()
      actions.start("place")
    },
    testId: "backup-failed-place",
  }
  const cancel: SheetAction | undefined = canCancel
    ? {
        label: panelCopy.cancel,
        onClick: () => actions.cancel(),
        disabled: busy,
        testId: "backup-cancel",
      }
    : undefined
  const charged = <FactBox facts={[{ label: copy.charged, value: copy[failure.charged] }]} />

  let props: SheetShellProps
  let boxes: ReactNode = charged
  switch (failure.kind) {
    case "declined": {
      const back = failure.step === "add" ? otherPlace : cancel
      props = {
        hero: "warning",
        title: copy.closed.title,
        lead: copy.closed.lead,
        primary: tryAgain,
        ...(back && { secondary: back }),
      }
      break
    }
    case "refused":
    case "credential-too-long": {
      const words = refusal?.copy ?? copy.refused.tooLong
      // The phone is the security key's fix, where the picker offers it.
      const phone =
        refusal?.kind === "key-no-prf" && choice !== "phone"
          ? place?.options.find((option) => option.id === "phone")
          : undefined
      props = {
        hero: "warning",
        title: words.title,
        lead: words.fix,
        primary: phone
          ? {
              label: copy.refused.usePhone,
              onClick: () => actions.add(phone.id),
              testId: "backup-failed-phone",
            }
          : tryAgain,
        ...(otherPlace && { secondary: otherPlace }),
      }
      break
    }
    case "changed":
      props = {
        hero: "warning",
        title: copy.changed.title,
        lead: copy.changed.lead,
        // Drops the attempt the change outdated, then reads the account's keys again.
        primary: {
          label: copy.changed.check,
          onClick: () => {
            if (canCancel) actions.cancel()
            else actions.dismiss()
            actions.retryRead("keys")
          },
          disabled: busy,
          testId: "backup-failed-keys",
        },
      }
      break
    case "route":
      props = {
        hero: "warning",
        title: copy.fees.title,
        lead: copy.fees.lead,
        primary: { ...tryAgain, onClick: () => actions.check(), loading: busy || checking },
        ...(cancel && { secondary: cancel }),
      }
      break
    case "corrupt":
      props = {
        hero: "error",
        title: copy.failed.title,
        lead: attentionLine.corrupt,
        primary: {
          label: panelCopy.startOver,
          onClick: () => actions.cancel(),
          disabled: busy,
          testId: "backup-cancel",
        },
      }
      break
    default:
      boxes = undefined
      props = {
        hero: "error",
        title: copy.failed.title,
        lead: copy.failed.lead,
        primary: tryAgain,
        secondary: {
          label: REPORT_LABEL[report],
          onClick: () => {
            setReport("sending")
            void sendFailureReport(failure).then((sent) => setReport(sent ? "sent" : "unsent"))
          },
          disabled: report === "sent",
          loading: report === "sending",
          testId: "backup-failed-report",
        },
      }
  }

  const leftover = failure.leftover && (
    <InfoBox title={copy.cleanup}>{refusal?.copy.cleanup ?? panelCopy.leftoverPasskey}</InfoBox>
  )
  // A recheck or a tap on this sheet that failed.
  const line = inline && (
    <p className="ww-search__error" aria-live="assertive" data-testid="backup-error">
      {failureLine(inline)}
    </p>
  )
  return (
    <div ref={sheet} tabIndex={-1} role="alert" className={styles.sheet}>
      <SheetShell {...props}>
        {boxes || leftover || line ? (
          <>
            {boxes}
            {leftover}
            {line}
          </>
        ) : undefined}
      </SheetShell>
    </div>
  )
}
