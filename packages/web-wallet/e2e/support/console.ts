import type { Page } from "@playwright/test"

const BENIGN_CONSOLE_ERROR =
  /externalized for browser|Failed to load resource/i

const PROOF_TIMING = /\[golden-ticket\]|\[Perf\]\[ProveTx\]/

export function collectPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("console", (msg) => {
    const text = msg.text()
    if (msg.type() === "error" && !BENIGN_CONSOLE_ERROR.test(text)) errors.push(text.slice(0, 300))
  })
  page.on("pageerror", (err) => errors.push(String(err).slice(0, 300)))
  return errors
}

export function forwardBrowserProblems(page: Page, label = "browser"): void {
  page.on("console", (msg) => {
    const type = msg.type()
    const text = msg.text()
    const problem = type === "error" || type === "warning"
    if (problem ? BENIGN_CONSOLE_ERROR.test(text) : !PROOF_TIMING.test(text)) return
    console.log(`[${label}:${type}] ${text.slice(0, 500)}`)
  })
  page.on("pageerror", (err) => console.log(`[${label}:pageerror] ${String(err).slice(0, 500)}`))
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "unknown"
    if (reason !== "net::ERR_ABORTED")
      console.log(`[${label}:requestfailed] ${request.url().slice(0, 300)} ${reason}`)
  })
}
