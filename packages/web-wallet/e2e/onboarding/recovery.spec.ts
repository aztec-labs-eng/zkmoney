import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  continueSignIn,
  signInPrompt,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
} from "../support/browser"
import { fundRegistrationDeposit } from "../support/l1"
import {
  expectRegistrationSheet,
  hasSettledIdentity,
  pendingRegistrationRecord as pendingRecord,
  revealedDepositAddress,
} from "../support/onboarding"

/**
 * Checkpoint walk for the deposit-driven registration machine: one registration
 * is driven through a fault at each phase boundary and must converge to `confirmed` on-chain.
 *
 *   checkpoint 1: claim blocked  → nothing is left behind: no record, no deposit address, nothing
 *                                  spent, and the wizard lands on the claim-retry modal, not a
 *                                  dead end
 *   checkpoint 2: retry          → the in-modal retry signs the claim against the healed endpoint,
 *                                  which mints the `awaiting_deposit` record and the deposit
 *                                  address it carries, and the deferred SIPA broadcast lands
 *                                  (`broadcast: true`)
 *   crash                        → a reload re-enters the pending step on the durable record
 *                                  alone, re-revealing the SAME deposit address
 *   checkpoints 3–5              → the L1 deposit is observed hands-free by credential-less
 *                                  detection (custody), the relayer's sweep registers the name,
 *                                  and only the Registry read closes the record; home renders the
 *                                  settled identity
 *
 * Faults are injected at the network edge (route interception), so the whole client machine —
 * session, store, boot detection, retry flow, detection loop — runs unmodified against the live
 * sandbox stack.
 *
 * Not walked: a re-broadcast from a RELOADED tab (passkey reuse + re-sign under the pending step's
 * manual retry). The recovered-account path does not register the account contract class with the
 * fresh tab's PXE, so the broadcast tx lands on L2 but the client throws ("Contract class not
 * found when getting class id preimage") and never stamps `broadcast` — the machine spins. Walk it
 * here once that registration gap is fixed.
 */
test("registration checkpoints: a fault at every phase boundary still converges", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("cp")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)

  // ── Checkpoint 1: the claim endpoint is down. The SIPA address commits to the fee, and the fee
  //    is the claim's signed-terms fee, so no address exists until the claim lands: the session
  //    must leave NOTHING behind — no record, nothing spent, no address a payer could send to —
  //    and the wizard must land on the claim-retry modal, not a dead end.
  await page.route("**/domain/sign", (route) => route.abort("connectionrefused"))

  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "Pick your tag" })).toBeVisible({
    timeout: 15_000,
  })
  // Create account starts the real passkey ceremony + PXE boot; the chained claim fails against
  // the blocked route.
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  await continuePastPhoneSteps(page)
  await expect(page.getByText("You're almost in")).toBeVisible({ timeout: 180_000 })
  expect(await pendingRecord(page)).toBeNull()

  // ── Checkpoint 2: the endpoint heals and the in-modal retry (keys still in memory, no second
  //    passkey prompt) signs the claim, which is what mints the record and the deposit address it
  //    carries, and the deferred SIPA broadcast lands. The click is retried — repeat cycles are
  //    safe by design: in-window claims replay free and the deposit address never changes.
  await page.unroute("**/domain/sign")
  const claimRetry = page.getByRole("button", { name: "Claim @tag" })
  await expect(async () => {
    if ((await pendingRecord(page))?.broadcast !== true) {
      await claimRetry.click({ timeout: 5_000 }).catch(() => {})
      await page.waitForTimeout(10_000)
    }
    expect((await pendingRecord(page))?.broadcast).toBe(true)
  }).toPass({ timeout: 180_000, intervals: [5_000] })
  const cp1 = (await pendingRecord(page))!
  expect(cp1.tag).toBe(handle)
  expect(cp1.phase).toBe("awaiting_deposit")
  expect(cp1.fundedAt).toBeUndefined()
  expect(cp1.sipaAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
  // The signup asked for no address, so the claim opens the wallet; the address is the pending
  // step's, on the claim route over the durable record.
  await page.getByRole("button", { name: "No thanks" }).click({ timeout: 180_000 })
  await page.goto(`/claim/${handle}`)
  await expectRegistrationSheet(page, handle, 120_000)
  const revealed = await revealedDepositAddress(page, 60_000)
  expect(revealed.toLowerCase()).toBe(cp1.sipaAddress.toLowerCase())

  // ── Crash: reload the tab. The wizard must re-enter the pending step on the durable record
  //    alone and re-reveal the SAME deposit address, with the live status check armed.
  await page.reload()
  await expectRegistrationSheet(page, handle, 120_000)
  // Same address, read off the copy control: the row itself shows it abbreviated.
  await expect(
    page.getByRole("button", { name: `Copy deposit address ${cp1.sipaAddress}` }),
  ).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole("button", { name: "Check again" })).toBeVisible()

  // ── Checkpoints 3→5: fund the deposit; no further user action, and no credentials — the
  //    reloaded tab holds no keys, so custody, entry, and the close are detection-driven.
  await fundRegistrationDeposit(cp1.sipaAddress)
  await expect
    .poll(async () => {
      const rec = await pendingRecord(page)
      if (rec?.phase !== "confirmed") await mineBlocks(1)
      return rec?.phase === "funded" || rec?.fundedAt !== undefined || rec?.sweptAt !== undefined
        ? "custody"
        : rec?.phase
    }, CHAIN_POLL)
    .toMatch(/custody|confirmed/)
  await expect
    .poll(async () => {
      const phase = (await pendingRecord(page))?.phase
      // The close rides the sweep's L1→L2 credit; nothing mines on its own under --no-ticker.
      if (phase !== "confirmed") await mineBlocks(1)
      return phase
    }, CHAIN_POLL)
    .toBe("confirmed")

  // Exit depends on who observed custody: with no keys in the tab, the record-identity entry
  // lands home LOCKED (the settled tag already in the nav; the passkey opens the wallet); a
  // session that held keys lands home open, and a fail-closed close routes to /enter. All three
  // lanes end at home with the settled tag.
  const home = page.getByText(/^(Balance|Main account)$/i)
  // The confirm step's field: the sign-in screen that precedes the prompt has one by the same name.
  const accountFound = page.getByTestId("confirm-tag").getByRole("textbox", { name: "Your tag" })
  // The locked pane and the /enter lane both hold at a sign-in prompt; pressing on drives them on.
  const prompt = signInPrompt(page)
  await expect(home.or(accountFound).or(prompt).first()).toBeVisible({ timeout: 180_000 })
  if (await prompt.first().isVisible()) await continueSignIn(page)
  await expect(home.or(accountFound).first()).toBeVisible({ timeout: 180_000 })
  if (await accountFound.isVisible()) {
    await accountFound.fill(handle)
    await page.getByRole("button", { name: "Login" }).click()
  }
  await expect(page.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: 180_000 })
  expect(await hasSettledIdentity(page, 300_000)).toBe(true)
  await expect(page.getByText(`@${handle}`).first()).toBeVisible()
})
