import { bestEffortSync, diagnosticText, toFailure, WalletError } from "@obsidion/core/errors"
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

export type ErrorModalPayload = {
  title: string
  message: string
  detail?: string
  error?: Error
  showReport?: boolean
  context?: string
  env?: PasskeyReportEnv
  diagnostics?: PasskeyDiagnostics
  link?: { label: string; href: string }
  retry?: { label: string; run: () => void }
}

export interface ErrorModal {
  readonly shown: ReadonlyStore<readonly ErrorModalPayload[]>
  dismiss(): void
  report(error: unknown, context: string, options?: ReportOptions): void
}

type ReportOptions = NonNullable<Parameters<PlatformErrors["report"]>[2]> & {
  diagnostics?: PasskeyDiagnostics
}

export function createErrorModal(tracker: PasskeyTelemetry): ErrorModal {
  const queue = errorQueue<ErrorModalPayload>()
  return {
    shown: queue.shown,
    dismiss: queue.dismiss,
    report: (raw, context, options) =>
      queue.raise({ ...errorPayload(raw, context, options), env: reportEnv(tracker) }),
  }
}

export const ErrorModalContext = createContext<ErrorModal | null>(null)

export function useErrorModal(): ErrorModal {
  const modal = useContext(ErrorModalContext)
  if (!modal) throw new WalletError("invariant", "A view rendered outside the wallet's error modal")
  return modal
}

export function useReport(): ErrorModal["report"] {
  return useErrorModal().report
}

export function reportEnv(tracker: PasskeyTelemetry): PasskeyReportEnv | undefined {
  return bestEffortSync("invariant", () => passkeyReportEnvFor(tracker.snapshot()), undefined)
}

const reloadRetry = { label: reload, run: () => void reloadPage() }

export function errorPayload(
  raw: unknown,
  context: string,
  options: ReportOptions = {},
): Omit<ErrorModalPayload, "env"> {
  const error = raw instanceof Error ? raw : new Error(nonErrorMessage(raw))
  const code = toFailure(raw).code
  const entry: ErrorEntry = errorCatalog[code]
  const words = errorCopy(raw) ?? codeCopy({ code }) ?? errorCatalog.unknown.words
  const retry =
    entry.retry === "reload" ? reloadRetry : entry.retry === "step" ? options.retry : undefined
  return {
    ...(entry.title
      ? { title: entry.title, message: words }
      : { title: options.title ?? "Unexpected error", message: options.message ?? words }),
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

function stackWithCauses(error: Error): string | undefined {
  const causes: string[] = []
  for (let cause = error.cause; cause instanceof Error && causes.length < 5; cause = cause.cause) {
    causes.push(`Caused by: ${cause.stack ?? diagnosticText(cause)}`)
  }
  return causes.length ? [error.stack ?? diagnosticText(error), ...causes].join("\n") : error.stack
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
