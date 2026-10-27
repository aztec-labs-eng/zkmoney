import { execFileSync } from "node:child_process"
import { e2eBuildEnv } from "@obsidion/e2e-harness/build-env"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "@playwright/test"
import { addVirtualAuthenticator, FLOW_TIMEOUT, forwardBrowserProblems } from "../support/browser"
import { L1_RPC } from "../support/l1"
import { onboard } from "../support/onboarding"
import { navigateTo, openDepositCoinStep, waitForDepositAddress } from "../support/wallet"

/**
 * Manual QA on the two-row sandbox (DAI and sUSDS). The deposit surfaces offer only Main's DAI. A token the table has
 * no row for, sent to one of the wallet's deposit addresses, is recovered from Settings. A deposit of the sUSDS row is
 * swept by hand into its own portal. USDS, under the sUSDS row, has no row of its own. The L1 wallet is an injected
 * provider that forwards to anvil, which signs for its own dev account.
 */
const MANIFEST_URL = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
/** Anvil dev account 7: no sandbox service sends from it. */
const WALLET = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"
const MINT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const AMOUNT = 5n * 10n ** 18n

function cast(args: string[]): string {
  return execFileSync("cast", [...args, "--rpc-url", L1_RPC], { encoding: "utf8" }).trim()
}
const balanceOf = (token: string, holder: string) =>
  BigInt(cast(["call", token, "balanceOf(address)(uint256)", holder]).split(/\s+/)[0]!)

/** The sandbox manifest's newest deployment: the pinned one. */
async function pinnedDeployment(): Promise<{ bridges: { underlying: string; portal: string }[] }> {
  const manifest = (await (await fetch(MANIFEST_URL)).json()) as {
    deployments: Awaited<ReturnType<typeof pinnedDeployment>>[]
  }
  return manifest.deployments.at(-1)!
}

/** USDS: the asset under the sUSDS row's token, with no row of its own. */
async function unlistedToken(): Promise<string> {
  const rows = (await pinnedDeployment()).bridges.map((b) => b.underlying.toLowerCase())
  for (const row of rows) {
    let asset: string
    try {
      asset = cast(["call", row, "asset()(address)"])
    } catch {
      continue
    }
    if (!rows.includes(asset.toLowerCase())) return asset
  }
  throw new Error("the sandbox lists no row over another token")
}

async function injectWallet(page: Page) {
  await page.addInitScript(
    ({ rpc, account }) => {
      const send = async (method: string, params: unknown[] = []) => {
        const res = await fetch(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
        })
        const body = await res.json()
        if (body.error) throw Object.assign(new Error(body.error.message), body.error)
        return body.result
      }
      // RainbowKit lists only its configured wallets; an injected provider flagged as Rabby is one.
      const provider = {
        isRabby: true,
        on: () => provider,
        removeListener: () => provider,
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          switch (method) {
            case "eth_requestAccounts":
            case "eth_accounts":
              return [account]
            case "wallet_requestPermissions":
            case "wallet_getPermissions":
              return [{ parentCapability: "eth_accounts" }]
            case "wallet_switchEthereumChain":
              return null
            case "eth_sendTransaction": {
              const [tx] = params as [Record<string, unknown>]
              return send(method, [{ ...tx, from: account }])
            }
            default:
              return send(method, params)
          }
        },
      }
      Object.defineProperty(window, "ethereum", { value: provider, configurable: true })
    },
    { rpc: L1_RPC, account: WALLET },
  )
}

test("a token with no row sent to a deposit address is recovered from Settings", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await injectWallet(page)

  await onboard(page, suiteHandle("rr"), FLOW_TIMEOUT)
  await navigateTo(page, "Deposit")
  const sipa = await waitForDepositAddress(page)
  const token = await unlistedToken()
  cast(["send", token, "mint(address,uint256)", sipa, AMOUNT.toString(), "--private-key", MINT_KEY])
  expect(balanceOf(token, sipa)).toBe(AMOUNT)
  const before = balanceOf(token, WALLET)

  await navigateTo(page, "Settings")
  await page.getByText("Recover a Deposit", { exact: true }).click()
  const form = page.getByRole("dialog", { name: "Recover a deposit token" })
  await form.getByLabel("Deposit address").fill(sipa)
  await form.getByLabel("Token address").fill(token)
  await form.getByRole("button", { name: "Continue" }).click()

  const sheet = page.getByRole("dialog").filter({ hasText: "USDS" }).last()
  await expect(sheet).toBeVisible({ timeout: 120_000 })
  const connect = sheet.getByRole("button", { name: "Connect wallet" })
  if (await connect.isVisible().catch(() => false)) {
    await connect.click()
    await page.getByRole("button", { name: "Rabby Wallet" }).first().click()
  }
  // "Recover", or "Recover to <address>" once the wallet is connected: either sends.
  await sheet
    .getByRole("button", { name: /^Recover( to |$)/ })
    .first()
    .click({ timeout: 120_000 })

  await expect.poll(() => balanceOf(token, sipa), { timeout: 240_000, intervals: [2_000] }).toBe(0n)
  expect(balanceOf(token, WALLET) - before).toBe(AMOUNT)
})

/** What the wallet names the row of `portal`: the profile's asset symbol, else the token's ERC-20 symbol. */
async function rowName(token: string, portal: string): Promise<string> {
  const profile = (await (await fetch(e2eBuildEnv.VITE_CONFIG_PROFILE_URL)).json()) as {
    current: string
    versions: Record<string, { assets?: { symbol: string; portal: string }[] }>
  }
  const named = profile.versions[profile.current]?.assets?.find(
    (asset) => asset.portal.toLowerCase() === portal.toLowerCase(),
  )
  return named?.symbol ?? cast(["call", token, "symbol()(string)"]).replace(/^"|"$/g, "")
}

test("the deposit surfaces offer only Main's token, never the Savings row's", async ({
  context,
  page,
}) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await injectWallet(page)
  const { share, portal } = await shareRow()
  const savings = await rowName(share, portal)

  await onboard(page, suiteHandle("rm"), FLOW_TIMEOUT)
  await navigateTo(page, "Deposit")
  const coinStep = await openDepositCoinStep(page)
  await coinStep.getByTestId("deposit-coin-select").click()
  const coins = await page
    .locator('[data-testid^="picker-"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")))
  expect(coins).toHaveLength(1)
  expect(coins).not.toContain(`picker-${savings}`)
  const main = coins[0]!.replace("picker-", "")
  await page.getByTestId(`picker-${main}`).click()
  await coinStep.getByTestId("deposit-coin-continue").click({ timeout: 180_000 })
  await expect(page.getByTestId("deposit-address")).toBeVisible({ timeout: 180_000 })
  const sheet = page.getByRole("dialog", { name: "Deposit address" })
  await expect(sheet).not.toContainText(savings)
  await sheet.getByRole("button", { name: "Close" }).click()
  await navigateTo(page, "Settings")
  await page.getByText("Limits", { exact: true }).click()
  const limits = page.getByTestId("about-limits-operation")
  await expect(limits).toContainText(`1 ${main}`)
  await expect(limits).not.toContainText(savings)
})

/** Anvil dev account 4 buys the sUSDS it sends; no sandbox service sends from it. */
const FUNDER_KEY = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"

/** The row whose token is an ERC-4626 share: sUSDS, a listed row other than the fee token's. */
async function shareRow(): Promise<{ share: string; asset: string; portal: string }> {
  for (const { underlying, portal } of (await pinnedDeployment()).bridges) {
    try {
      return { share: underlying, asset: cast(["call", underlying, "asset()(address)"]), portal }
    } catch {
      continue
    }
  }
  throw new Error("the sandbox lists no share row")
}

/** Holds the sandbox relayer still, so the deposit waits at its address for a hand sweep. */
function relayer(signal: "STOP" | "CONT") {
  const pids = execFileSync("pgrep", ["-f", "oxide-relayer/dest/bin/oxide-relayer.js"], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/)
  for (const pid of pids) execFileSync("kill", [`-${signal}`, pid])
}

test("a listed token's deposit is swept by hand on its own row", async ({ context, page }) => {
  test.setTimeout(FLOW_TIMEOUT)
  await addVirtualAuthenticator(context, page)
  forwardBrowserProblems(page)
  await injectWallet(page)

  await onboard(page, suiteHandle("rs"), FLOW_TIMEOUT)
  await navigateTo(page, "Deposit")
  const sipa = await waitForDepositAddress(page)
  const { share, asset, portal } = await shareRow()
  relayer("STOP")
  try {
    const funder = execFileSync("cast", ["wallet", "address", FUNDER_KEY], {
      encoding: "utf8",
    }).trim()
    cast([
      "send",
      asset,
      "mint(address,uint256)",
      funder,
      AMOUNT.toString(),
      "--private-key",
      MINT_KEY,
    ])
    cast([
      "send",
      asset,
      "approve(address,uint256)",
      share,
      AMOUNT.toString(),
      "--private-key",
      FUNDER_KEY,
    ])
    cast([
      "send",
      share,
      "deposit(uint256,address)",
      AMOUNT.toString(),
      sipa,
      "--private-key",
      FUNDER_KEY,
    ])
    const funded = balanceOf(share, sipa)
    expect(funded).toBeGreaterThan(0n)
    const portalBefore = balanceOf(share, portal)

    await navigateTo(page, "Activity")
    const row = page
      .getByRole("main")
      .getByText(/sUSDS|Deposit/)
      .first()
    await expect(row).toBeVisible({ timeout: 180_000 })
    await row.click()
    await page.getByRole("button", { name: "Sweep manually" }).click({ timeout: 180_000 })
    const sheet = page.getByRole("dialog").filter({ hasText: "Sweep now" }).last()
    const connect = sheet.getByRole("button", { name: "Connect wallet" })
    if (await connect.isVisible().catch(() => false)) {
      await connect.click()
      await page.getByRole("button", { name: "Rabby Wallet" }).first().click()
    }
    await sheet.getByRole("button", { name: "Sweep now" }).click({ timeout: 120_000 })

    await expect
      .poll(() => balanceOf(share, sipa), { timeout: 240_000, intervals: [2_000] })
      .toBe(0n)
    // The sweep deposits into the sUSDS row's own portal, less that row's fee.
    const credited = balanceOf(share, portal) - portalBefore
    expect(credited).toBeGreaterThan(0n)
    expect(credited).toBeLessThan(funded)
  } finally {
    relayer("CONT")
  }
})
