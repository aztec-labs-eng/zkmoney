import { execFileSync } from "node:child_process"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { CHAIN_POLL, mineBlocks } from "../support/chain"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { L1_RECIPIENT, L1_RPC } from "../support/l1"
import { onboard } from "../support/onboarding"
import { openDepositSheet, waitForDepositPool } from "../support/wallet"

/**
 * Manual QA on the sandbox's gold bridge, on the local stack only: the shared coordinator funds no gold. XAUt sent to a
 * fresh deposit address lands in Gold, which shows it in troy ounces with its USD value, and a withdrawal delivers XAUt
 * to an Ethereum address through the sandbox relayer. The recipient's L1 XAUt balance is the assertion local state
 * cannot fake.
 */
const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
/** The mock XAUt's `mint` is open to anyone; anvil #0 sends it. */
const MINT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** 1.5 oz, under the gold Portal's 2 oz deposit cap. */
const DEPOSIT = 1_500_000n
/** The sandbox gold row's sweep tip. */
const SWEEP_TIP = 25n

function cast(args: string[]): string {
  return execFileSync("cast", [...args, "--rpc-url", L1_RPC], { encoding: "utf8" }).trim()
}
const balanceOf = (token: string, holder: string) =>
  BigInt(cast(["call", token, "balanceOf(address)(uint256)", holder]).split(/\s+/)[0]!)

/** The gold token of the sandbox's newest deployment, read off its gold feature. */
async function goldToken(): Promise<string> {
  const manifest = (await (await fetch(MANIFEST_URL)).json()) as {
    deployments: {
      bridges: { bridgeId?: string; token: string }[]
      features?: Record<string, { project: string; bridges: Record<string, string> }>
    }[]
  }
  const deployment = manifest.deployments.at(-1)!
  const feature = Object.values(deployment.features ?? {}).find((f) => f.project === "gold")
  if (!feature)
    throw new Error(
      "The sandbox deployment lists no gold feature; deploy it without OXIDE_SANDBOX_GOLD=0",
    )
  const bridge = deployment.bridges.find((b) => b.bridgeId === feature.bridges.gold)
  if (!bridge)
    throw new Error(
      `The gold feature binds ${feature.bridges.gold}, which is no bridge of the deployment`,
    )
  return bridge.token
}

/** The Gold screen's balance in base units, read off its `1.25 oz` figure. */
async function goldOunces(page: Page): Promise<bigint | undefined> {
  const text = await page.getByTestId("gold-balance").innerText()
  const match = /^([\d,]+(?:\.\d+)?) oz$/.exec(text.trim())
  if (!match) return undefined
  const [whole, fraction = ""] = match[1]!.replace(/,/g, "").split(".")
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"))
}

test("gold: XAUt deposited to a fresh address lands in Gold and withdraws to Ethereum", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  const xaut = await goldToken()

  await onboard(page, suiteHandle("gold"), FLOW_TIMEOUT)
  await waitForDepositPool(page)
  await page.getByTestId("home-gold-row").click({ timeout: 60_000 })
  await expect(page.getByTestId("gold-screen")).toBeVisible()
  await expect(page.getByTestId("gold-price")).toHaveText("$4,000.00")

  await page.getByTestId("gold-deposit").click()
  await expect(page.locator(".ww-deposit__coin")).toHaveCount(1)
  const address = await openDepositSheet(page)
  const sipa = (await address.getAttribute("title"))!
  expect(sipa).toMatch(/^0x[0-9a-fA-F]{40}$/)
  await page
    .getByRole("dialog", { name: "Deposit address" })
    .getByRole("button", { name: "Close" })
    .click()
  cast(["send", xaut, "mint(address,uint256)", sipa, DEPOSIT.toString(), "--private-key", MINT_KEY])

  // The relayer sweeps the address, less the row's tip, and the claim lands in a block.
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return goldOunces(page)
      },
      { timeout: CHAIN_POLL.timeout * 3, intervals: [5_000] },
    )
    .toBe(DEPOSIT - SWEEP_TIP)
  await expect(page.getByTestId("gold-value")).toHaveText("$5,999.90")

  const before = balanceOf(xaut, L1_RECIPIENT)
  await page.getByTestId("gold-withdraw").click()
  const sheet = page.getByTestId("gold-withdraw-sheet")
  await sheet.getByLabel("Ethereum address").fill(L1_RECIPIENT)
  await sheet.getByLabel(/Amount/).fill("1")
  await expect(sheet.getByTestId("gold-withdraw-net")).toBeVisible({ timeout: 60_000 })
  await expect(sheet.getByTestId("gold-withdraw-submit")).toBeEnabled({ timeout: 60_000 })
  await sheet.getByTestId("gold-withdraw-submit").click()

  // The relayer releases the burn once its L2→L1 message is proven: the recipient gets 1 oz less the fee and tip.
  await expect
    .poll(
      async () => {
        await mineBlocks(1)
        return balanceOf(xaut, L1_RECIPIENT) - before
      },
      { timeout: FLOW_TIMEOUT, intervals: [10_000] },
    )
    .toBeGreaterThan(900_000n)
})
