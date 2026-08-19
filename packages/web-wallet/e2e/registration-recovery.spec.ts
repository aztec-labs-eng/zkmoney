import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, forwardBrowserProblems, hasSettledIdentity } from "./helpers"

/**
 * Checkpoint walk for the registration machine (DESIGN.md §3.4.3): one registration is driven
 * through a fault at every phase boundary and must converge to `confirmed` on-chain.
 *
 *   checkpoint 1: claim blocked        → a durable `claiming` record exists before anything was
 *                                        spent
 *   crash                              → a reload re-enters the wizard on that record (pending
 *                                        step)
 *   checkpoint 2: bundle response lost → the pre-POST attempt stamp survives; the server took
 *                                        custody and the client never heard
 *   checkpoints 3–5                    → detection discovers the landed op by its receipt and the
 *                                        Registry read alone closes the record; home renders the
 *                                        settled identity
 *
 * Faults are injected at the network edge (route interception), so the whole client machine —
 * session, store, boot detection, retry flow, detection loop — runs unmodified against the live
 * sandbox stack.
 */
const FLOW_TIMEOUT = Number(process.env.E2E_TIMEOUT_MS ?? 2_400_000)

// PendingRegistrationStore key under the WebStorageAdapter prefix.
const RECORDS_KEY = "obsidion.@obsidion/pending-registration/records"

interface StoredRecord {
  tag: string
  phase: string
  attempt?: { userOpHash: string }
  userOpHash?: string
  retries: number
}

function pendingRecord(page: Page): Promise<StoredRecord | null> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const records = Object.values(JSON.parse(raw) as Record<string, unknown>)
    return (records[0] as StoredRecord | undefined) ?? null
  }, RECORDS_KEY)
}

test("registration checkpoints: a fault at every phase boundary still converges", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT + 420_000)
  const handle = `cp${Date.now().toString(36)}`
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  // ── Checkpoint 1: the claim endpoint is down. The session must leave a durable `claiming` record
  //    (stamped BEFORE the first backend call) and no op bookmarks.
  await page.route("**/domain/sign", (route) => route.abort("connectionrefused"))

  await page.goto(`/claim/${handle}`)
  await page.getByRole("button", { name: "No thanks" }).click()
  await expect(page.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 })
  await page.getByRole("button", { name: /Unlock access/ }).click()
  await expect(page.getByText(`Welcome @${handle}`)).toBeVisible({ timeout: 30_000 })
  // Real passkey ceremony + PXE boot, then the claim modal.
  await page.getByRole("button", { name: "Create account" }).click()
  await expect(page.getByText("You're almost in")).toBeVisible({ timeout: FLOW_TIMEOUT })
  // The claim fails against the blocked route, but the durable record is stamped first.
  await page.getByRole("button", { name: "Claim @tag" }).click()
  await expect
    .poll(async () => (await pendingRecord(page))?.phase, { timeout: FLOW_TIMEOUT })
    .toBe("claiming")
  const cp1 = (await pendingRecord(page))!
  expect(cp1.tag).toBe(handle)
  expect(cp1.attempt).toBeUndefined()
  expect(cp1.userOpHash).toBeUndefined()

  // ── Crash: reload the tab. The wizard must re-enter on the durable record, with the claim
  //    endpoint healed and the bundle RESPONSE now being lost — the request reaches the server
  //    (custody taken), the client never hears back.
  await page.unroute("**/domain/sign")
  let bundlePostsReachedServer = 0
  await page.route("**/bundler/bundle", async (route) => {
    await route.fetch() // forward to account-service — the op IS submitted
    bundlePostsReachedServer++
    await route.abort() // ...but the app never sees the response
  })
  await page.reload()
  await expect(page.getByText(`Claiming @${handle}`)).toBeVisible({ timeout: 120_000 })

  // ── Post-crash retry: in-memory keys died with the tab, so the retry is two explicit clicks —
  //    test-mode X sign-in, then the passkey assertion (virtual authenticator, no prompt).
  await page.getByRole("button", { name: "Sign in and retry" }).click()
  const finish = page.getByRole("button", { name: "Use your passkey to finish" })
  await expect(finish).toBeVisible({ timeout: 60_000 })

  // ── Checkpoint 2: the attempt hash is stamped before the POST, and the lost response leaves it
  //    as the poll target. On a fast sandbox the bookmark is transient — the op mines in seconds
  //    and the confirming close clears it — so "advanced" is bookmark OR terminal close; either
  //    proves the stamped op reached the server, since the response never made it back. The
  //    finish click is retried: the reloaded tab's PXE may still be booting ("wallet not ready"),
  //    and repeat cycles are safe by design — in-window claims and sponsor slots replay free, and
  //    a re-POST of the same op is the server's typed duplicate.
  const advanced = async () => {
    const rec = await pendingRecord(page)
    return (
      rec?.attempt?.userOpHash !== undefined ||
      rec?.userOpHash !== undefined ||
      rec?.phase === "confirmed"
    )
  }
  // Once keys are in memory the button renames to "Retry claiming @…" — match both titles.
  const retry = page.getByRole("button", { name: /Use your passkey to finish|Retry claiming/ })
  await expect(async () => {
    if (!(await advanced())) {
      await retry.click({ timeout: 5_000 }).catch(() => {})
      await page.waitForTimeout(10_000)
    }
    expect(await advanced()).toBe(true)
  }).toPass({ timeout: 600_000, intervals: [5_000] })

  // ── Checkpoints 3→5: no further user action. The detection loop discovers the landed op (by
  //    receipt or the Registry read directly) and only the chain closes the record.
  await page.unroute("**/bundler/bundle")
  await expect
    .poll(async () => (await pendingRecord(page))?.phase, { timeout: 600_000 })
    .toBe("confirmed")
  // The op could only land through the forwarded-then-dropped POST — the loss was real.
  expect(bundlePostsReachedServer).toBeGreaterThan(0)

  // Exit depends on who observed the close: the wizard's own tick writes the identity and lands
  // home; a close observed by the background loop routes fail-closed to /enter (no identity is
  // fabricated), where the passkey re-entry finishes. Both end at home with the settled tag.
  const home = page.getByText("Total private balance")
  const enterPasskey = page.getByRole("button", { name: "Continue with passkey" })
  await expect(home.or(enterPasskey).first()).toBeVisible({ timeout: 600_000 })
  if (await enterPasskey.isVisible()) {
    await enterPasskey.click()
    await expect(page.getByRole("heading", { name: "Account found" })).toBeVisible({
      timeout: 600_000,
    })
    await page.getByRole("textbox", { name: "Your @tag" }).fill(handle)
    await page.getByRole("button", { name: "Confirm" }).click()
  }
  await expect(page.getByText("Total private balance")).toBeVisible({ timeout: 600_000 })
  expect(await hasSettledIdentity(page)).toBe(true)
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
