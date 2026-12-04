import { bestEffortSync, toFailure, WalletError } from "@obsidion/core/errors"
import { errorQueue, type PlatformErrors, type ReadonlyStore } from "@obsidion/front-core"
import {
  type PasskeyDiagnostics,
  type PasskeyReportEnv,
  type PasskeyTelemetry,
  passkeyReportEnvFor,
} from "@obsidion/passkey-web"
import {
  codeCopy,
  errorCatalog,
  errorCopy,
  type ErrorEntry,
} from "@obsidion/wallet-features/errorCatalog"
import { reload } from "@obsidion/wallet-features/errorCatalog.copy"
import { createContext, useContext } from "react"
import { LIMITS_DOCS_URL } from "../lib/links"
import { reloadPage } from "../platform/storage/pageExit"

/** What the error modal shows for one failure. */
export type ErrorModalPayload = {
  title: string
  message: string
  /** Raw technical payload, rendered smaller under the message. */
  detail?: string
  /** The error a report describes. A report sends its name, code, scrubbed message and frames. */
  error?: Error
  /** Show Copy + Report: the entry's severity is `failure`. */
  showReport?: boolean
  /** Flow tag included in shared error reports, e.g. "deposit:send". */
  context?: string
  /** Device and passkey provider when the modal was raised; a report sends it. */
  env?: PasskeyReportEnv
  /** A passkey sheet's snapshot of the attempt behind the error; a report sends it. */
  diagnostics?: PasskeyDiagnostics
  /** A docs page that explains the error. */
  link?: { label: string; href: string }
  /** A way to try the failed step again, offered as a button that closes the modal first. */
  retry?: { label: string; run: () => void }
}

/** The page's error modal: the failures it shows, one at a time, and the report that raises one. */
export interface ErrorModal {
  /** The failure on screen first, then the ones waiting. */
  readonly shown: ReadonlyStore<readonly ErrorModalPayload[]>
  /** Closes the failure on screen; the next one waiting takes its place. */
  dismiss(): void
  report(error: unknown, context: string, options?: ReportOptions): void
}

/** What a report adds to its failure: the platform's options, and a passkey sheet's snapshot. */
type ReportOptions = NonNullable<Parameters<PlatformErrors["report"]>[2]> & {
  diagnostics?: PasskeyDiagnostics
}

/**
 * The page's one error modal, built before anything can fail: a failure raised before a host mounts
 * waits in its queue, and every host shows the same queue.
 */
export function createErrorModal(tracker: PasskeyTelemetry): ErrorModal {
  const queue = errorQueue<ErrorModalPayload>()
  return {
    shown: queue.shown,
    dismiss: queue.dismiss,
    report: (raw, context, options) =>
      queue.raise({ ...errorPayload(raw, context, options), env: reportEnv(tracker) }),
  }
}

/** The wallet's entry provides the page's error modal to every view under it. */
export const ErrorModalContext = createContext<ErrorModal | null>(null)

export function useErrorModal(): ErrorModal {
  const modal = useContext(ErrorModalContext)
  if (!modal) throw new WalletError("invariant", "A view rendered outside the wallet's error modal")
  return modal
}

/** How a view outside a Session reports a failure. A view inside one reports through its platform. */
export function useReport(): ErrorModal["report"] {
  return useErrorModal().report
}

/** The device and passkey provider a report sends; undefined when they can't be described. */
export function reportEnv(tracker: PasskeyTelemetry): PasskeyReportEnv | undefined {
  return bestEffortSync("invariant", () => passkeyReportEnvFor(tracker.snapshot()), undefined)
}

const reloadRetry = { label: reload, run: () => void reloadPage() }

/**
 * What the modal shows for a caught value, by its code's entry. A code with its own title shows its
 * title and words; any other takes the call site's title and words where it gives them. Report is
 * offered for a failure, and for a passkey sheet's report, whose snapshot is what it sends; the
 * button is the one the entry's `retry` names.
 */
export function errorPayload(
  raw: unknown,
  context: string,
  options: ReportOptions = {},
): Omit<ErrorModalPayload, "env"> {
  const error = raw instanceof Error ? raw : new Error(nonErrorMessage(raw))
  const code = toFailure(raw).code
  const entry: ErrorEntry = errorCatalog[code]
  const words = errorCopy(raw) ?? (code === "unknown" ? undefined : codeCopy({ code }))
  const retry =
    entry.retry === "reload" ? reloadRetry : entry.retry === "step" ? options.retry : undefined
  return {
    ...(entry.title
      ? { title: entry.title, message: words ?? error.message }
      : {
          title: options.title ?? "Unexpected error",
          message: options.message ?? words ?? error.message,
        }),
    context,
    ...(entry.link && { link: { label: entry.link, href: LIMITS_DOCS_URL } }),
    ...((entry.severity === "failure" || options.diagnostics) && {
      detail: stackWithCauses(error),
      error,
      showReport: true,
    }),
    ...(retry && { retry }),
    ...(options.diagnostics && { diagnostics: options.diagnostics }),
  }
}

/** The error's stack, then each cause's after "Caused by:", so a wrapped failure keeps its frames. */
function stackWithCauses(error: Error): string | undefined {
  const causes: string[] = []
  for (let cause = error.cause; cause instanceof Error && causes.length < 5; cause = cause.cause) {
    causes.push(`Caused by: ${cause.stack ?? cause.message}`)
  }
  return causes.length ? [error.stack ?? error.message, ...causes].join("\n") : error.stack
}

function nonErrorMessage(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return String(raw)
  try {
    return objectMessage(raw as Record<string, unknown>)
  } catch {
    return "Non-Error object that cannot be read"
  }
}

function objectMessage(raw: Record<string, unknown>): string {
  const { message, shortMessage, code } = raw
  const text = [message, shortMessage].find(
    (v): v is string => typeof v === "string" && v.trim() !== "",
  )
  const codeText = typeof code === "number" || typeof code === "string" ? String(code) : undefined
  if (text) return codeText ? `${text} (code ${codeText})` : text
  if (codeText) return `Error code ${codeText}`
  const keys = Object.keys(raw).filter((k) => /^[A-Za-z_$][\w$]{0,31}$/.test(k))
  if (keys.length === 0) return "Non-Error object with no named keys"
  return `Non-Error object with keys: ${keys.slice(0, 10).join(", ")}`
}
