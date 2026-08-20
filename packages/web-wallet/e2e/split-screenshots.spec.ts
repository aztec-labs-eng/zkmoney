/**
 * Screenshot capture for the split-link feature — NOT a CI assertion suite. Drives the real app
 * against the local sandbox (VITE_ENABLE_SPLIT_LINKS=true, VITE_PROVER_ENABLED=false) and writes
 * PNGs to docs/paylink/screenshots/. Run explicitly:
 *
 *   VITE_ENABLE_SPLIT_LINKS=true VITE_PROVER_ENABLED=false pnpm exec playwright test split-screenshots
 *
 * Navigation deliberately mirrors real users: the creator stays in-app (a page.goto reloads the
 * app and drops the in-memory MSK behind the unlock gate), while members opening the share link
 * ride the invite pane's /enter round-trip — unlock with the passkey, return to the link via
 * `state.next`. The expired/reclaim state is not captured: expiry is a fixed 7 days out.
 */
import { execSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, onboard } from "./helpers"

const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 1_200_000)
const BACKEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../backend")
const SHOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/paylink/screenshots")
const FUND_AMOUNT = (100n * 10n ** 18n).toString()
const VIEWPORT = { width: 430, height: 932 }

const mark = (s: string) => console.log(`[stage] ${s} ${new Date().toISOString()}`)

function shot(page: Page, name: string) {
  mark(`shot ${name}`)
  return page.screenshot({ path: resolve(SHOT_DIR, name) })
}

async function fund(page: Page, address: string) {
  mark(`fund ${address.slice(0, 10)}`)
  const out = execSync(
    `pnpm exec tsx scripts/fundSandboxAssertedDeposit.ts ${address} ${FUND_AMOUNT}`,
    { cwd: BACKEND_DIR, stdio: "pipe", timeout: 400_000 },
  ).toString()
  const m = out.match(/DEPOSIT_PARAMS: (\{.*\})/)
  if (!m) throw new Error(`funding produced no DEPOSIT_PARAMS:\n${out.slice(-800)}`)
  await page.evaluate(
    (p) => localStorage.setItem("webwallet.pendingDeposits", JSON.stringify([p])),
    JSON.parse(m[1]!),
  )
}

/** Open the share link the way a returning user does: the goto reload drops the MSK, so the
 *  invite pane offers "Open wallet" → /enter → passkey → back to the link via `state.next`.
 *  Boot can be slow, so wait for EITHER the pane or the loaded link view before branching. */
async function openLinkSignedIn(page: Page, fragment: string, handle: string) {
  await page.goto(`/link#${fragment}`)
  const open = page.getByRole("button", { name: "Open wallet" })
  const pot = page.getByText("pot ·")
  await expect(open.or(pot).first()).toBeVisible({ timeout: 180_000 })
  if (await open.isVisible().catch(() => false)) {
    await open.click()
    await page.getByRole("button", { name: "Continue with passkey" }).click()
    // The chain stores only the tag's FINGERPRINT, so /enter asks for the tag itself.
    // (isVisible() returns immediately — waitFor is what actually waits for the screen.)
    const tagBox = page.getByRole("textbox", { name: "Your @tag" })
    const tagAsked = await tagBox
      .waitFor({ state: "visible", timeout: 30_000 })
      .then(() => true)
      .catch(() => false)
    if (tagAsked) {
      await tagBox.fill(handle)
      await page.getByRole("button", { name: "Confirm" }).click()
    }
    await expect(page).toHaveURL(/\/link#/, { timeout: 120_000 })
  }
  await expect(pot).toBeVisible({ timeout: 180_000 })
}

test("split link: capture the flow screenshots", async ({ browser }) => {
  test.setTimeout(FLOW_TIMEOUT * 3)
  mkdirSync(SHOT_DIR, { recursive: true })

  mark("onboard A")
  const ctxA = await browser.newContext({ viewport: VIEWPORT })
  const pageA = await ctxA.newPage()
  forwardBrowserProblems(pageA)
  await addVirtualAuthenticator(ctxA, pageA)
  const addressA = await onboard(pageA, `sa${Date.now().toString(36)}`, FLOW_TIMEOUT)
  await fund(pageA, addressA)

  mark("onboard B")
  const ctxB = await browser.newContext({ viewport: VIEWPORT })
  const pageB = await ctxB.newPage()
  forwardBrowserProblems(pageB)
  await addVirtualAuthenticator(ctxB, pageB)
  const handleB = `sb${Date.now().toString(36)}`
  const addressB = await onboard(pageB, handleB, FLOW_TIMEOUT)

  // ── Create: in-app from home (a goto would reload into the unlock gate) ──
  mark("create form")
  await pageA.getByRole("button", { name: "Create payment link" }).click()
  await pageA.getByText("Split a pot with friends instead").click()
  // No seed: the L1 deposit is claimed lazily on the FIRST SPEND, so the create form's
  // balance gate would refuse a seed before any spend has run. The pot is funded on the
  // link view below, whose Add flow is the first spend.
  await pageA.getByPlaceholder("Member address (0x…)").fill(addressB)
  await expect(pageA.getByText("2 of 10")).toBeVisible()
  await shot(pageA, "01-create.png")

  await pageA.getByRole("button", { name: "Continue" }).click()
  await expect(pageA.getByText("Starting an empty pot")).toBeVisible()
  await shot(pageA, "02-confirm.png")

  mark("create tx")
  await pageA.getByRole("button", { name: "Create split link" }).click()
  await expect(pageA.getByText("Split link created")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await shot(pageA, "03-success.png")

  const linkUrl = await pageA.getByText(/\/link#/).first().textContent()
  const fragment = (linkUrl ?? "").split("/link#")[1]
  if (!fragment) throw new Error(`no fragment on the success screen: ${linkUrl}`)

  // ── Invite states need no wallet at all — capture them as soon as the link exists ──
  mark("invite states")
  const ctxC = await browser.newContext({ viewport: VIEWPORT })
  const pageC = await ctxC.newPage()
  await addVirtualAuthenticator(ctxC, pageC)
  await pageC.goto(`/link#${fragment}`)
  // The analytics consent dialog mounts on some routes only — dismiss it when present.
  await pageC
    .getByRole("button", { name: "No thanks" })
    .click({ timeout: 10_000 })
    .catch(() => {})
  await expect(pageC.getByText("You're invited to a shared pot")).toBeVisible({ timeout: 60_000 })
  await shot(pageC, "06-invite.png")
  await pageC.getByRole("button", { name: "Create your wallet" }).click()
  await expect(pageC).toHaveURL(/\/enter/)
  await shot(pageC, "07-onboarding-entry.png")

  // ── Pot view: A stays in-app via the success pane's View link ──
  mark("pot view")
  await pageA.getByRole("button", { name: "View link" }).click()
  await expect(pageA.getByText("pot ·")).toBeVisible({ timeout: 180_000 })
  await pageA.getByPlaceholder("0.00").first().fill("6")
  await pageA.getByRole("button", { name: "Add", exact: true }).click()
  await expect(pageA.getByText("1 contribution", { exact: false })).toBeVisible({
    timeout: FLOW_TIMEOUT,
  })
  mark("second contribution")
  await pageA.getByPlaceholder("0.00").first().fill("4")
  await pageA.getByRole("button", { name: "Add", exact: true }).click()
  await expect(pageA.getByText("2 contributions")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await shot(pageA, "04-pot.png")

  mark("sign A")
  await pageA.getByRole("button", { name: "Sign these amounts" }).click()
  await expect(pageA.getByText("you signed")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await shot(pageA, "05-signatures.png")

  await ctxC.close()

  // ── Non-member watch state: a FRESH context onboards (the invite-pane context already
  // dismissed the consent dialog, which the onboard helper clicks unconditionally) ──
  mark("onboard D")
  const ctxD = await browser.newContext({ viewport: VIEWPORT })
  const pageD = await ctxD.newPage()
  try {
    await addVirtualAuthenticator(ctxD, pageD)
    const handleD = `sd${Date.now().toString(36)}`
    await onboard(pageD, handleD, FLOW_TIMEOUT)
    await openLinkSignedIn(pageD, fragment, handleD)
    await expect(pageD.getByText("watch the pot")).toBeVisible({ timeout: 60_000 })
    await shot(pageD, "09-watch-only.png")
  } catch (e) {
    console.log(`[stage] onboard D failed (09 skipped): ${e}`)
  }
  await ctxD.close()

  // ── B signs & pays out (2 of 2 executes), then the paid-out view ──
  mark("B pays out")
  await openLinkSignedIn(pageB, fragment, handleB)
  await pageB.getByRole("button", { name: /Sign & pay out/ }).click()
  await expect(pageB.getByText("Pot paid out")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await shot(pageB, "08-paid-out.png")

  await ctxA.close()
  await ctxB.close()
  mark("done")
})
