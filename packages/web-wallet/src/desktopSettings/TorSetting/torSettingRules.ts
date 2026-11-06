import type { DesktopTorSetting } from "../state"

/** The launcher's proxy address when none is set; the launcher's `DEFAULT_TOR_PROXY` must match. */
export const DEFAULT_TOR_PROXY = "127.0.0.1:9150"

/** A Tor change that saving would make; each restarts the app. */
export type TorChange = "on" | "off" | "proxy"

/** The change saving would make to the running launcher's Tor; none when the fields match it. */
export function pendingTorChange(
  checked: boolean,
  address: string,
  tor: DesktopTorSetting,
): TorChange | undefined {
  if (checked !== tor.running) return checked ? "on" : "off"
  return checked && address !== tor.proxy ? "proxy" : undefined
}

/**
 * The Tor fields a save sends: only those the user changed, and Tor's state on a reset. The
 * launcher keeps its file's value for a field left out.
 */
export function torSaveFields(o: {
  reset: boolean
  tor: boolean
  savedTor: boolean
  proxy: string
  savedProxy: string
}): { torEnabled?: boolean; torProxy?: string } {
  return {
    ...(o.reset || o.tor !== o.savedTor ? { torEnabled: o.tor } : {}),
    ...(o.proxy !== o.savedProxy ? { torProxy: o.proxy } : {}),
  }
}

/** What testing a proxy address found. */
export type TorTestResult = "reachable" | "unreachable" | "bad-address" | "no-answer"

/** The launcher's answer to a proxy test, as a result. */
export function torTestResult(
  answer: "no-answer" | { ok: true; reachable?: boolean } | { ok: false; code?: string },
): TorTestResult {
  if (answer === "no-answer") return "no-answer"
  if (answer.ok) return answer.reachable === true ? "reachable" : "unreachable"
  return answer.code === "bad-address" ? "bad-address" : "no-answer"
}
