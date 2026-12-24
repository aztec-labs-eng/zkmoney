import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "../support/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import {
  addVirtualAuthenticator,
  signInPrompt,
  continuePastPhoneSteps,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
} from "../support/browser"
import { fundRegistrationDeposit } from "../support/l1"
import {
  expectRegistrationSheet,
  FIRST_LOAD_MS,
  hasSettledIdentity,
  openActivationDeposit,
  passReadyCard,
  pendingRegistrationRecord as pendingRecord,
} from "../support/onboarding"
import { homeScreen, shownTag } from "../support/wallet"

/**
 * Checkpoint walk for the deposit-driven registration machine: one registration
 * is driven through a fault at each phase boundary and must converge to `confirmed` on-chain.
 *
 *   checkpoint 1: claim blocked  → nothing is left behind: no record, no deposit address, nothing
 *                                  spent, and the wizard lands on the claim-retry modal, not a
 *                                  dead end
 *   checkpoint 2: retry          → the in-modal retry signs the claim against the healed endpoint,
 *                                  which mints the `awaiting_deposit` record and enters the wallet;
 *                                  the activation card's deposit screen lands the address's first
 *                                  broadcast (`broadcast: true`)
 *   crash                        → a fresh load keeps the durable record and the SAME deposit
 *                                  address
 *   checkpoints 3–5              → the L1 deposit is observed hands-free (custody), the reloaded
 *                                  tab requests its sweep on the master key it cached, the
 *                                  relayer's sweep registers the name, and only the Registry read
 *                                  closes the record; home renders the settled identity
 *
 * Faults are injected at the network edge (route interception), so the whole client machine —
 * session, store, boot detection, retry flow, detection loop — runs unmodified against the live
 * sandbox stack. `registration-restart.spec.ts` walks a first broadcast that fails.
 */
test("registration checkpoints: a fault at every phase boundary still converges", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  const handle = suiteHandle("cp")
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  // The shell's analytics question would cover home.
  await page.addInitScript(() => {
    window.__zkmWalletSeed = {
      ...window.__zkmWalletSeed,
      "obsidion.obsidion_config:analyticsConsent": "false",
    }
  })

  // ── Checkpoint 1: the claim endpoint is down. The SIPA address commits to the fee, and the fee
  //    is the claim's signed-terms fee, so no address exists until the claim lands: the session
  //    must leave NOTHING behind and land on the claim-retry modal, not a dead end.
  await page.route("**/domain/sign", (route) => route.abort("connectionrefused"))

  await page.goto(`/claim/${handle}`)
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({
    timeout: FIRST_LOAD_MS,
  })
  await page.getByTestId("unlock-access").click()
  await expectRegistrationSheet(page, handle)
  // Real passkey ceremony + PXE boot; the chained claim fails against the blocked route.
  await page.getByRole("button", { name: /^Deposit/ }).click()
  await continuePastPhoneSteps(page)
  await passReadyCard(page)
  await expect(page.getByText("You're almost in")).toBeVisible({ timeout: 180_000 })
  expect(await pendingRecord(page)).toBeNull()

  // ── Checkpoint 2: the endpoint heals and the in-modal retry (keys still in memory, no second
  //    passkey prompt) signs the claim, which mints the record and enters the wallet. The click is
  //    retried: in-window claims replay free and the deposit address never changes.
  await page.unroute("**/domain/sign")
  const claimRetry = page.getByRole("button", { name: "Claim @tag" })
  const deposit = page.getByTestId("activation-deposit")
  await expect(async () => {
    if (await claimRetry.isVisible()) await claimRetry.click()
    await expect(deposit).toBeVisible({ timeout: 30_000 })
  }).toPass({ timeout: 180_000 })
  // Home's deposit screen keeps the claimed tag and broadcasts.
  await openActivationDeposit(page)
  await expect
    .poll(async () => (await pendingRecord(page))?.broadcast, { timeout: 180_000 })
    .toBe(true)
  const cp1 = (await pendingRecord(page))!
  expect(cp1.tag).toBe(handle)
  expect(cp1.phase).toBe("awaiting_deposit")
  expect(cp1.fundedAt).toBeUndefined()
  expect(cp1.sipaAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)

  // ── Crash: reopen the wallet in a fresh document. The record must survive with the SAME
  //    deposit address. The reads above see the in-memory store, so wait for its writes to land.
  await page.evaluate(() => window.__zkmWalletStorage?.flush())
  await page.goto("/")
  const reloaded = await pendingRecord(page)
  expect(reloaded?.sipaAddress).toBe(cp1.sipaAddress)
  expect(reloaded?.broadcast).toBe(true)

  // ── Checkpoints 3→5: fund the deposit; no further user action and no prompt — custody, the sweep
  //    request and the close all run in the background of the reloaded tab.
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

  // The sweep request takes the master key, so the tab ends home and open, with no sign-in.
  await expect(homeScreen(page)).toBeVisible({ timeout: 180_000 })
  await expect(signInPrompt(page)).toHaveCount(0)
  expect(await hasSettledIdentity(page, 300_000)).toBe(true)
  await expect(shownTag(page, handle)).toBeVisible()
})
