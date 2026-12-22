import type { Hex } from "viem"
import { WalletError, bestEffort, type ErrorCode } from "@obsidion/core/errors"
import { clockPasses, within, type HelperPageTransfer, type Page } from "@obsidion/front-core"
import { errorCatalog, errorCopy } from "@obsidion/wallet-features/errorCatalog"

export const DESKTOP_SETTINGS_PATH = "/desktop-settings"

export interface DesktopL1Bridge {
  l1SubmitPath: string
  settingsPath?: string
  capabilities: readonly string[]
}

interface SubmissionStatus {
  state:
    | "pending"
    | "checking"
    | "authorized"
    | "sending"
    | "refused"
    | "submitted"
    | "superseded"
    | "error"
  txHash?: Hex
  message?: string
  check?: number
}

const recheckTimedOut = () => new WalletError("desktop.recheckTimeout")

const REFUSAL_MESSAGE_MAX = 500
export const RECHECK_BUDGET_MS = 15_000
const POLL_INTERVAL_MS = 2_000
const APPROVAL_MIN_WATCH_MS = 2 * POLL_INTERVAL_MS
const DEFAULT_TIMEOUT_MS = 5 * 60_000

export function getDesktopL1Bridge(): DesktopL1Bridge | null {
  const raw = (globalThis as { __ZKMONEY_DESKTOP_BRIDGE__?: unknown }).__ZKMONEY_DESKTOP_BRIDGE__
  if (!raw || typeof raw !== "object") return null
  const { l1SubmitPath, settingsPath, capabilities } = raw as Record<string, unknown>
  if (typeof l1SubmitPath !== "string" || !l1SubmitPath.startsWith("/")) return null
  return {
    l1SubmitPath,
    ...(typeof settingsPath === "string" && settingsPath.startsWith("/") ? { settingsPath } : {}),
    capabilities: Array.isArray(capabilities)
      ? capabilities.filter((c): c is string => typeof c === "string")
      : [],
  }
}

export function getDesktopSettingsPath(): string | null {
  return getDesktopL1Bridge()?.settingsPath ?? null
}

export function isDesktopL1SubmitActive(): boolean {
  return getDesktopL1Bridge() !== null && typeof window.ethereum === "undefined"
}

export async function submitViaDesktopBridge(
  params: HelperPageTransfer,
  clock: Pick<Page, "now" | "seconds">,
): Promise<Hex> {
  const bridge = getDesktopL1Bridge()
  if (!bridge) throw new WalletError("invariant", "Desktop L1 bridge is not available")
  if (params.recheck && !bridge.capabilities.includes("recheck")) {
    throw new WalletError("desktop.updateRequired")
  }

  const createResponse = await fetch(bridge.l1SubmitPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      tx: params.tx,
      display: params.display,
      ...(params.recheck ? { recheck: true } : {}),
    }),
  })
  if (createResponse.status === 409) throw new WalletError("desktop.sendOpen")
  if (!createResponse.ok) {
    throw new WalletError(
      "desktop.bridgeRefused",
      `Desktop bridge refused the transaction: ${await createResponse.text()}`,
    )
  }
  const { id, submitUrl } = (await createResponse.json()) as { id: string; submitUrl?: string }
  if (submitUrl) params.onHelperOpened?.(submitUrl)

  const timeoutMs = params.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const deadline = clock.now() + timeoutMs
  const stop = new AbortController()
  let answered = 0
  let approved = false
  const poll = async (): Promise<Hex> => {
    while (await clockPasses(clock.seconds, clock.now() + POLL_INTERVAL_MS, stop.signal)) {
      const response = await fetch(`${bridge.l1SubmitPath}/${id}`, { signal: stop.signal })
      if (!response.ok) throw new WalletError("desktop.requestExpired", `HTTP ${response.status}`)
      const status = (await response.json()) as SubmissionStatus
      if (status.state === "submitted" && status.txHash) return status.txHash
      if (
        params.recheck &&
        status.state === "checking" &&
        status.check &&
        status.check > answered
      ) {
        if (deadline - clock.now() <= APPROVAL_MIN_WATCH_MS) continue
        answered = status.check
        const answer = await answerCheck(
          `${bridge.l1SubmitPath}/${id}/recheck`,
          status.check,
          params.recheck,
          { deadline, clock, signal: stop.signal },
          async () => params.beforeApprove?.(id),
          () => (approved = true),
        )
        if (!answer.ok) throw answer.error
        continue
      }
      if (status.state === "refused") throw helperEnded(status, "desktop.requestStopped")
      if (status.state === "superseded") throw new WalletError("desktop.requestReplaced")
      if (status.state === "error") throw helperEnded(status, "desktop.helperFailed")
    }
    throw new WalletError("aborted", "desktop bridge wait ended")
  }
  const pollUntilDeadline = async (): Promise<Hex> => {
    let polling = true
    const polled = poll().finally(() => (polling = false))
    try {
      return await within(polled, "desktop bridge", { ms: timeoutMs })
    } catch (error) {
      if (!polling) throw error
      throw new WalletError("desktop.requestTimedOut")
    }
  }
  try {
    return await pollUntilDeadline()
  } catch (error) {
    throw approved ? new WalletError("desktop.sendUnresolved", undefined, { cause: error }) : error
  } finally {
    stop.abort()
  }
}

const helperEnded = ({ state, message }: SubmissionStatus, silent: ErrorCode) =>
  message === undefined
    ? new WalletError(silent)
    : new WalletError("desktop.helperStopped", `the helper page's request is ${state}`, {
        data: { reason: message },
      })

type CheckAnswer = { ok: true } | { ok: false; error: unknown }

async function answerCheck(
  url: string,
  check: number,
  recheck: () => Promise<void>,
  { deadline, clock, signal }: { deadline: number; clock: Pick<Page, "now">; signal: AbortSignal },
  record: () => Promise<void>,
  onApprove: () => void,
): Promise<CheckAnswer> {
  const post = (body: object) =>
    bestEffort(
      "unknown",
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ check, ...body }),
        signal,
      }),
    )
  const left = () => deadline - clock.now()
  let answered = false
  const answering = Promise.resolve()
    .then(recheck)
    .then(() => {
      if (answered || left() < APPROVAL_MIN_WATCH_MS) throw recheckTimedOut()
      return record()
    })
    .then(
      (): CheckAnswer => ({ ok: true }),
      (error: unknown): CheckAnswer => ({ ok: false, error }),
    )
  const answer = await within(answering, "desktop recheck", {
    ms: Math.min(RECHECK_BUDGET_MS, left() - APPROVAL_MIN_WATCH_MS),
  }).catch(
    (error: unknown): CheckAnswer => ({
      ok: false,
      error: error instanceof WalletError && error.code === "timeout" ? recheckTimedOut() : error,
    }),
  )
  answered = true
  const outcome: CheckAnswer =
    answer.ok && left() < APPROVAL_MIN_WATCH_MS ? { ok: false, error: recheckTimedOut() } : answer
  if (!outcome.ok) {
    const message = errorCopy(outcome.error) ?? errorCatalog.unknown.words
    await post({ ok: false, message: message.slice(0, REFUSAL_MESSAGE_MAX) })
    return outcome
  }
  onApprove()
  await post({ ok: true })
  return outcome
}
