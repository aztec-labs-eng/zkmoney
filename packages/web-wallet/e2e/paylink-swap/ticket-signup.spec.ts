import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test } from "@playwright/test"
import { CHAIN_POLL, mineBlocks, warpChainBy } from "../support/chain"
import {
  addVirtualAuthenticator,
  continuePastPhoneSteps,
  forwardBrowserProblems,
  raceErrorModal,
  readAccountStorage,
  FLOW_TIMEOUT,
} from "../support/browser"
import {
  isIdentitySettled,
  onboard,
  pendingRegistrationRecord,
  storedRegistrationTerms,
} from "../support/onboarding"
import { fundWalletBalance } from "../support/l1"
import { walletBalance } from "../support/wallet"

type StoredBurn = { recipient: string; phase: string; l2TxHash?: string; error?: string }
type StoredRow = { title: string; pending?: boolean; dismissedAt?: number }

// One onboarded creator funds a link; a visitor with no account takes its golden ticket. The tag
// is reserved on the passkey and the wallet opens at once; Home then claims the link and funds the
// registration in one batch on its own, the bell carrying it, and the running relayer finalizes the
// burn and sweeps the address.
test("golden ticket: the visitor enters on the passkey and the wallet claims and registers in the background", async ({
  browser,
  context,
  page,
}) => {
  test.setTimeout(3 * FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  forwardBrowserProblems(page, "creator")
  const creatorAddress = await onboard(page, suiteHandle("gtc"), FLOW_TIMEOUT)
  await fundWalletBalance(page, creatorAddress, 50n * 10n ** 18n)
  await page.getByRole("button", { name: "Create payment link" }).click()
  await page.getByLabel("Amount", { exact: true }).fill("20")
  await page.getByLabel("Add note (optional)").fill("golden ticket")
  await page.getByRole("button", { name: "Next" }).click()
  await page.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(page.getByTestId("paylink-create")).toBeEnabled({ timeout: 180_000 })
  await page.getByTestId("paylink-create").click()
  await raceErrorModal(page, "Date created")
  await page.getByRole("button", { name: "Copy paylink" }).click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toContain("/link#")
  await mineBlocks(2)
  await warpChainBy(605)

  const handle = suiteHandle("gtv")
  const visitorContext = await browser.newContext()
  try {
    const visitor = await visitorContext.newPage()
    await addVirtualAuthenticator(visitorContext, visitor)
    forwardBrowserProblems(visitor, "visitor")
    await visitor.goto(link)
    await expect(visitor.getByText("golden ticket")).toBeVisible({ timeout: 120_000 })
    // The amount read here is what the signup's split is priced on.
    await expect(visitor.getByText("$20", { exact: true })).toBeVisible({ timeout: 120_000 })
    const receive = visitor.getByRole("button", { name: /Receive to zk.money/ })
    await expect(receive).toBeEnabled({ timeout: 60_000 })
    await expect(receive).toContainText("Private")
    await receive.click()
    await visitor.getByLabel("Your tag").fill(handle)
    await visitor.getByRole("button", { name: "Claim tag" }).click()
    // The ticket path: the welcome and the passkey, never the deposit terms.
    await expect(visitor.getByText(`Welcome ${handle}!`)).toBeVisible({ timeout: 60_000 })
    await expect(visitor.getByRole("heading", { name: "Get instant access" })).toHaveCount(0)
    // The payment's split sits with the passkey, so what the account costs is no surprise later.
    const youReceive = visitor.getByTestId("paylink-signup-you-receive")
    await expect(youReceive).toBeVisible({ timeout: 60_000 })
    await expect(youReceive).not.toContainText("Checking", { timeout: 60_000 })
    const kept = parseFloat((await youReceive.textContent()) ?? "")
    expect(kept).toBeGreaterThan(15)
    expect(kept).toBeLessThan(20)
    await expect(visitor.getByTestId("paylink-signup-tag-price")).toHaveText("Waived")
    // One sheet: the passkey's points, the split and its one button, which opens the browser's
    // prompt with no second sheet between.
    await expect(visitor.getByRole("button", { name: "Create account with passkey" })).toHaveCount(
      0,
    )
    await continuePastPhoneSteps(visitor)

    // The reservation is the wizard's last step: "All set!" (transient), the consent prompt, then
    // Home, with nothing to review and no deposit asked.
    await expect(visitor.getByRole("heading", { name: "Help improve zk.money" })).toBeVisible({
      timeout: 300_000,
    })
    expect(await visitor.getByRole("button", { name: "Claim", exact: true }).count()).toBe(0)
    await visitor.getByRole("button", { name: "No thanks" }).click()
    await expect(visitor.getByText("Balance", { exact: true })).toBeVisible({
      timeout: FLOW_TIMEOUT,
    })

    // The ticket priced the name: waived, and bound to this link.
    const terms = (await storedRegistrationTerms(visitor)) as {
      feeWaived: boolean
      paylinkFunded?: boolean
      paylinkId?: string
    }
    expect(terms).toMatchObject({ feeWaived: true, paylinkFunded: true })
    expect(terms.paylinkId).toBeTruthy()
    await expect(
      visitor.getByRole("heading", { name: /^(Activate account|Get instant access)$/ }),
    ).toHaveCount(0)

    // Home reports the address publishing, then its own claim, in the hero.
    const hero = visitor.getByTestId("secure-name-notice")
    await expect(hero).toContainText(new RegExp(`(Setting up|Claiming) @${handle}`), {
      timeout: 120_000,
    })

    // The claim's burn goes out with no tap: the passkey is the virtual authenticator's to approve.
    const record = await pendingRegistrationRecord(visitor)
    expect(record?.sipaAddress).toMatch(/^0x/)
    const sipa = record!.sipaAddress.toLowerCase()
    const burn = async () => {
      const records = await readAccountStorage<Record<string, StoredBurn>>(
        visitor,
        "@obsidion/withdrawals/records",
      )
      return Object.values(records ?? {}).find((r) => r.recipient.toLowerCase() === sipa) ?? null
    }
    await expect
      .poll(
        async () => {
          const b = await burn()
          if (b?.phase === "failed") throw new Error(b.error ?? "the funding burn failed")
          return b?.l2TxHash
        },
        { timeout: 420_000, intervals: [5_000] },
      )
      .toMatch(/^0x/)
    expect(await visitor.getByRole("button", { name: "Claim", exact: true }).count()).toBe(0)
    // The feed explains the balance: the slice that pays for the name shows as what left.
    await expect(
      visitor.locator(".zkm-activity-row").filter({ hasText: "Registration" }),
    ).toContainText(/-\$\d/, { timeout: 120_000 })

    // The relayer finalizes the burn and sweeps the address; the registration settles behind the
    // bell, and nothing about it reads as a withdrawal.
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return (await pendingRegistrationRecord(visitor))?.phase
        },
        { timeout: 600_000, intervals: [10_000] },
      )
      .toBe("confirmed")
    await expect
      .poll(async () => {
        await mineBlocks(1)
        return isIdentitySettled(visitor)
      }, CHAIN_POLL)
      .toBe(true)
    const rows = await readAccountStorage<Record<string, StoredRow>>(
      visitor,
      "@obsidion/app-notifications/records",
    )
    const titles = Object.values(rows ?? {})
      .filter((r) => !r.dismissedAt)
      .map((r) => r.title)
    expect(titles).toContain(`@${handle} is registered`)
    expect(titles.filter((t) => /withdraw/i.test(t))).toEqual([])
    await expect(hero).toHaveCount(0)
    // The link's payment, less the slice that funded the name.
    await expect
      .poll(
        async () => {
          await mineBlocks(1)
          return walletBalance(visitor)
        },
        { timeout: 300_000, intervals: [10_000] },
      )
      .toBeGreaterThan(15)
  } finally {
    await visitorContext.close()
  }
})
