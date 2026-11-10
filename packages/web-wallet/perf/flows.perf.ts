/**
 * One perf sample (docs/web-wallet/performance.md): a funded account sends to another by @tag,
 * reloads, and signs in again on a wiped browser, each flow measured on its own (probe.ts).
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  forwardBrowserProblems,
  unlockIfLocked,
  wipeBrowserData,
} from "../e2e/support/browser"
import { onboard } from "../e2e/support/onboarding"
import { interceptEvents } from "../e2e/support/telemetry"
import { expect, test, type Page } from "../e2e/support/test"
import {
  depositIntoWallet,
  navigateTo,
  SIPA_POOL_TARGET,
  sendToTag,
  waitForDepositPool,
} from "../e2e/support/wallet"
import { Probe, type FlowSample } from "./probe"

const OUT = resolve(process.env.PERF_OUT ?? "bench-out")
const DEPOSIT_TOKENS = 40n
const SEND_AMOUNT = 12
const FLOW_MS = 180_000
const OPERATIONAL = ["boot:balanceSettled", "boot:historyAtHead"]

const home = (page: Page) => page.getByText(/^(Balance|Main account)$/i)

/** The sdk's per-transaction split, `[Perf][ProveTx] sim=874ms ...`, as ms by phase. */
function proveTxPhases(line: string): Record<string, number> {
  const phases: Record<string, number> = {}
  for (const [, name, ms] of line.matchAll(/(\w+)=(\d+)ms/g)) phases[name] = Number(ms)
  return phases
}

/** A probe that saw nothing would hide a regression rather than show one. */
function expectMeasured(sample: FlowSample): void {
  expect(sample.cpuMs, `${sample.flow}: renderer CPU`).toBeGreaterThan(0)
  expect(sample.rpcCalls, `${sample.flow}: RPC calls`).toBeGreaterThan(0)
  if (process.platform === "linux")
    expect(sample.peakMemoryMb, `${sample.flow}: peak memory`).not.toBeNull()
}

test("perf sample: send, reload, sign in", async ({ browser, baseURL, context, page }, info) => {
  test.setTimeout(1_200_000)
  const profiled = info.repeatEachIndex === 0
  const profileDir = profiled ? join(OUT, "profile") : undefined
  if (profileDir) mkdirSync(profileDir, { recursive: true })
  const probe = await Probe.attach(browser, context, profileDir)

  const recipientContext = await browser.newContext({ baseURL })
  const recipientPage = await recipientContext.newPage()
  await addVirtualAuthenticator(recipientContext, recipientPage)
  const recipient = suiteHandle("rx")
  await onboard(recipientPage, recipient, FLOW_MS)
  await recipientContext.close()

  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page, "sender")
  // The prover runs one transaction at a time, so a send's line is the last before its report.
  let lastProveTx: string | undefined
  page.on("console", (msg) => {
    const text = msg.text()
    if (text.includes("[Perf][ProveTx]")) lastProveTx = text
  })
  // The wallet reports a send once it mines (`duration_ms`); analytics consent turns that on.
  let sent: { at: number; proveTx?: string } | undefined
  await interceptEvents(page, (_method, body) => {
    const event = body as { event?: string; props?: { duration_ms?: number } } | undefined
    if (event?.event === "send_submitted" && event.props?.duration_ms !== undefined)
      sent = { at: Date.now(), proveTx: lastProveTx }
  })
  await onboard(page, suiteHandle("sd"), FLOW_MS, { consent: "grant" })
  await depositIntoWallet(page, DEPOSIT_TOKENS)
  // The pool refill publishes in the background until it is full; nothing else may run in a flow.
  await waitForDepositPool(page, SIPA_POOL_TARGET)
  const flows: FlowSample[] = []

  await probe.start("send", page)
  lastProveTx = undefined
  await sendToTag(page, recipient, SEND_AMOUNT)
  await expect.poll(() => sent, { timeout: FLOW_MS, intervals: [50] }).toBeDefined()
  const phases = proveTxPhases(sent!.proveTx ?? "")
  expect(phases.total, "the send's [Perf][ProveTx] line").toBeDefined()
  probe.point("ready", sent!.at)
  flows.push({ ...(await probe.stop()), phases })
  await navigateTo(page, "Home")

  await probe.start("boot", page)
  await page.reload()
  await unlockIfLocked(page, home(page), FLOW_MS)
  probe.point("ready", await probe.reached(OPERATIONAL, FLOW_MS))
  flows.push(await probe.stop())

  await wipeBrowserData(context, page)
  await page.goto("/")
  await expect(page.getByTestId("create-wallet")).toBeVisible({ timeout: FLOW_MS })
  await probe.start("sign-in", page)
  await page.goto("/enter")
  await continueSignIn(page, FLOW_MS)
  await afterOnePrompt(page, home(page), FLOW_MS)
  probe.point("home")
  probe.point("ready", await probe.reached(OPERATIONAL, FLOW_MS))
  flows.push(await probe.stop())

  flows.forEach(expectMeasured)
  mkdirSync(join(OUT, "samples"), { recursive: true })
  const sample = { run: info.repeatEachIndex, profiled, flows }
  writeFileSync(join(OUT, "samples", `${info.repeatEachIndex}.json`), JSON.stringify(sample))
})
