import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { getAuthKeys } from "@oxide/l1-contracts"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { expect, test, type Page } from "../support/test"
import { mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
  raceErrorModal,
  readWalletKey,
  FLOW_TIMEOUT,
} from "../support/browser"
import { onboard, pendingRegistrationRecord } from "../support/onboarding"
import { fundWalletBalance, L1_RPC } from "../support/l1"

const SHOTS = process.env.E2E_SHOTS_DIR

/** Both frame sizes of what the page shows now. */
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  for (const [width, height] of [
    [402, 879],
    [1280, 832],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/${name}-${width}x${height}.png` })
  }
}

// A golden-ticket signup takes a backup the way a plain one does (golden-ticket.md §4.1, §4.5): the
// backup is made after the sign-up passkey and before the account derives, the ticket's binding
// moves to the two-key address, and the ticket's registration installs both keys.
test("golden ticket: a backup passkey at sign-up rides the ticket's registration", async ({
  browser,
  context,
  page,
}) => {
  test.skip(
    process.env.VITE_BACKUP_PASSKEY_SIGNUP !== "true",
    "needs a build with VITE_BACKUP_PASSKEY_SIGNUP=true",
  )
  test.setTimeout(3 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  // The creator signs up without a backup.
  const creatorAddress = await onboard(page, suiteHandle("gbc"), FLOW_TIMEOUT, {
    afterPasskey: async () => {
      await page.getByTestId("signup-ready-continue").click({ timeout: 180_000 })
    },
  })
  await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("20")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Date created")
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  await mineBlocks(2)
  await warpChainBy(605)

  const handle = suiteHandle("gbv")
  const visitorContext = await browser.newContext()
  try {
    const visitor = await visitorContext.newPage()
    await addVirtualAuthenticator(visitorContext, visitor)
    forwardBrowserProblems(visitor, "visitor")
    await visitor.goto(link)
    const receive = visitor.getByRole("button", { name: /Receive to zk.money/ })
    await expect(receive).toBeEnabled({ timeout: 120_000 })
    await receive.click()
    await visitor.getByLabel("Your tag").fill(handle)
    await expect(visitor.getByTestId("paylink-signup-tag-price")).toHaveText("Free with ticket", {
      timeout: 60_000,
    })
    await visitor.getByRole("button", { name: new RegExp(`^Claim @${handle} and `) }).click()
    await continuePastPhoneSteps(visitor)

    const ready = visitor.getByTestId("signup-passkey-ready")
    await expect(ready).toHaveAttribute("data-level", "poor", { timeout: 180_000 })
    await shot(visitor, "c4-a3s-poor")
    await visitor.getByTestId("signup-ready-backup").click()
    await expect(visitor.getByTestId("signup-backup-add")).toBeVisible()
    await shot(visitor, "c5-a3-backup")
    await visitor.getByTestId("signup-backup-add").click()
    const done = visitor.getByTestId("signup-account-ready-continue")
    await expect(done).toHaveText("Claim your payment", { timeout: 180_000 })
    await shot(visitor, "c6-a4-account-ready")
    await done.click()
    await expect(visitor.getByText(/^(Balance|Main account)$/i)).toBeVisible({ timeout: 300_000 })
    await shot(visitor, "c12-home")

    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await pendingRegistrationRecord(visitor))?.phase
        },
        { timeout: 600_000, intervals: [10_000] },
      )
      .toBe("confirmed")
    const rootId = (await readWalletKey(visitor, "webwallet.credentialId"))!
    const map = JSON.parse(
      (await readWalletKey(visitor, "obsidion.obsidion_web_passkey_identity_map"))!,
    ) as { entries: Record<string, { l2Address: string; backup?: { account: string } }> }
    const [, backup] = Object.entries(map.entries).find(([id]) => id !== rootId)!
    expect(backup.l2Address.toLowerCase()).toBe(map.entries[rootId]!.l2Address.toLowerCase())
    const client = createPublicClient({ chain: foundry, transport: http(L1_RPC) })
    expect(await getAuthKeys(client, backup.backup!.account as Address)).toHaveLength(2)
  } finally {
    await visitorContext.close()
  }
})
