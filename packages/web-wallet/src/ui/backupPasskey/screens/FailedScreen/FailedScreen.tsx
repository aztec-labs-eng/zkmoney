import { useRef } from "react"
import {
  FactBox,
  InfoBox,
  SheetShell,
  type SheetAction,
  type SheetShellProps,
} from "@obsidion/web-ds"
import { WalletError } from "@obsidion/core/errors"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { useSession } from "../../../../session/session"
import { useSubmit } from "../../../parts/hooks"
import { useDomEffect } from "../../../parts/useDomEffect"
import { failureLine } from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import { reportFailureAnswered } from "@obsidion/wallet-features/flows/backupPasskey/backupFunnel"
import { attentionLine, panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import type { BackupScreenProps } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import copy from "@obsidion/wallet-features/backupPasskey/screens/FailedScreen/FailedScreen.copy"
import styles from "./FailedScreen.module.css"
import {
  failedSheet,
  placeUnder,
  type SheetKind,
  type SheetMove,
} from "@obsidion/wallet-features/backupPasskey/failedSheet"
import { sendFailureReport } from "@obsidion/wallet-features/flows/backupPasskey/failureReport"

const backupRefused = (error: unknown): boolean =>
  error instanceof WalletError && error.code === "passkey.backupRefused"

function wordsOf(kind: SheetKind, error: unknown): Pick<SheetShellProps, "title" | "lead"> {
  switch (kind) {
    case "closed":
      return copy.closed
    case "refused": {
      const title = backupRefused(error) && errorCopy(error, "title")
      return title ? { title, lead: errorCopy(error, "fix") } : copy.tooLong
    }
    case "changed":
      return copy.changed
    case "addedAfterAll":
      return copy.addedAfterAll
    case "fees":
      return copy.fees
    case "damaged":
      return { title: copy.failed.title, lead: attentionLine.corrupt }
    case "mismatch":
      return { title: copy.failed.title, lead: copy.mismatch }
    case "failed":
      return copy.failed
  }
}

/** C1, C2, C4, C5 and C8: what failed, what it charged, and the way on. */
export function FailedScreen({ screen, actions }: BackupScreenProps<"failed">) {
  const { failure, busy, checking, canCancel, inline } = screen
  const { platform } = useSession().page
  const { status, submit } = useSubmit(() => sendFailureReport(platform.errors, failure))
  const sheet = useRef<HTMLDivElement>(null)
  // It replaces the screen the user acted on, whose focus went with it.
  useDomEffect(() => sheet.current?.focus(), [])

  const place = placeUnder(screen.under)
  const { kind, primary, secondary } = failedSheet(screen)
  const { title, lead } = wordsOf(kind, failure.error)
  const moves: Record<SheetMove, Omit<SheetAction, "testId">> = {
    retry: {
      label: panelCopy.tryAgain,
      onClick: () =>
        failure.step === "approve"
          ? actions.approve()
          : failure.step === "fund"
          ? actions.fund()
          : actions.add(place?.selected),
    },
    phone: {
      label: copy.usePhone,
      onClick: () => {
        actions.pick("phone")
        actions.add("phone")
      },
    },
    back: { label: place ? copy.otherPlace : panelCopy.cancel, onClick: () => actions.dismiss() },
    cancel: {
      label: kind === "damaged" ? copy.startOver : panelCopy.cancel,
      // A sheet whose only way on is dropping the attempt drops it at once.
      onClick: () =>
        primary === "cancel" ? actions.cancel("failure_sheet") : actions.askCancel("failure_sheet"),
    },
    close: { label: panelCopy.cancel, onClick: () => (actions.close ?? actions.dismiss)() },
    keys: {
      label: copy.check,
      onClick: () => {
        if (canCancel) actions.cancel("check_passkeys")
        else actions.dismiss()
        actions.retryRead("keys")
      },
    },
    check: { label: panelCopy.tryAgain, onClick: () => actions.check(), loading: checking },
    report: {
      label: copy.report[status],
      onClick: () => void submit(),
      loading: status === "sending",
      disabled: status === "sent",
    },
  }
  const action = (move?: SheetMove): SheetAction | undefined =>
    move && {
      ...moves[move],
      onClick: () => {
        reportFailureAnswered(platform.telemetry, kind, move)
        moves[move].onClick()
      },
      disabled: busy || moves[move].disabled,
      testId: `backup-failed-${move}`,
    }

  const charged = kind !== "failed"
  return (
    <div ref={sheet} tabIndex={-1} role="group" aria-label={title} className={styles.sheet}>
      <SheetShell
        hero={kind === "failed" || kind === "damaged" || kind === "mismatch" ? "error" : "warning"}
        title={title}
        lead={lead}
        primary={action(primary)}
        secondary={action(secondary)}
      >
        {charged || failure.leftover || inline ? (
          <>
            {charged && <FactBox facts={[{ label: copy.charged, value: copy[failure.charged] }]} />}
            {failure.leftover && (
              <InfoBox title={copy.cleanup}>
                {(backupRefused(failure.error) && errorCopy(failure.error, "cleanup")) ||
                  panelCopy.leftoverPasskey}
              </InfoBox>
            )}
            {inline && (
              <p className="ww-search__error" role="alert" data-testid="backup-error">
                {failureLine(inline)}
              </p>
            )}
          </>
        ) : undefined}
      </SheetShell>
    </div>
  )
}
