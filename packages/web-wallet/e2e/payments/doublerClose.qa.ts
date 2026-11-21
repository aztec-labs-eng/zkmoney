import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { expect, test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  FLOW_TIMEOUT,
  forwardBrowserProblems,
  raceErrorModal,
} from "../support/browser"
import { mineBlocks, warpChainBy } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet, navigateTo } from "../support/wallet"

/**
 * Manual QA on a sandbox started with --no-ticker, so the chain clock stays near wall time and a flip's drand round comes
 * out within minutes. The creator stakes their own Double or nothing pot until a flip loses, settles that lost flip from
 * the treasury section, moves the idle pot into the treasury 48 hours later on the chain's clock, and withdraws the
 * treasury: the steps a game whose play is off needs to give its pot back.
 */
const DRAND = /^https:\/\/api\.drand\.sh\//
const HOURS_48 = 48 * 3600

const dollars = (text: string | null) => Number((text ?? "").replace(/[^0-9.]/g, ""))

async function treasury(page: Page): Promise<number> {
  const box = page.getByTestId("doubler-treasury")
  return dollars(await box.locator("dd").first().textContent())
}

async function rpc<T>(url: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  const body = (await res.json()) as { result: T; error?: { message: string } }
  if (body.error) throw new Error(`${method}: ${body.error.message}`)
  return body.result
}

/**
 * The node's finalized tip follows anvil's `finalized` tag, 64 L1 blocks behind the head, so after a warp it stays on
 * the far side of it. The PXE then sees logs older than MAX_TX_LIFETIME that are not finalized and refuses to sync.
 * Mining past the tag lets finality catch up to every block before the warp, as it would on a chain where two days
 * actually passed. The warp's own block is proven by the last L1 block, so finality stops one short of it.
 */
async function finalizeWarp(lastBlockBeforeWarp: number): Promise<void> {
  await rpc("http://127.0.0.1:8545", "anvil_mine", ["0x46"])
  type Tips = { finalized: { block: { number: number } } }
  await expect
    .poll(
      async () => {
        const tips = await rpc<Tips>(process.env.AZTEC_NODE_URL ?? "http://localhost:8080", "node_getChainTips")
        return tips.finalized.block.number
      },
      { timeout: 120_000, intervals: [2_000] },
    )
    .toBeGreaterThanOrEqual(lastBlockBeforeWarp)
}

async function chainNow(): Promise<number> {
  const res = await fetch(process.env.AZTEC_NODE_URL ?? "http://localhost:8080", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_getBlockData", params: ["latest"] }),
  })
  const body = (await res.json()) as { result: { header: { globalVariables: { timestamp: string } } } }
  return Number(body.result.header.globalVariables.timestamp)
}

test("doubler: close an idle pot, then withdraw it", async ({ context, page }) => {
  test.setTimeout(20 * FLOW_TIMEOUT)
  forwardBrowserProblems(page, "creator")
  await addVirtualAuthenticator(context, page)
  await page.context().route(DRAND, (route) => route.continue())
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await onboard(page, suiteHandle("dbc"), FLOW_TIMEOUT)
  // With no ticker, a deposit's L1 to L2 message ripens only in a mined block: mine slowly while it waits.
  const miner = setInterval(() => void mineBlocks(1).catch(() => undefined), 20_000)
  try {
    await depositIntoWallet(page, 100n)
  } finally {
    clearInterval(miner)
  }
  console.log(`[close-qa] creator funded, chain ahead of wall time by ${(await chainNow()) - Math.floor(Date.now() / 1000)} s`)

  await navigateTo(page, "Games")
  await page.getByText("Start a game", { exact: true }).click()
  await page.getByText("Double or nothing", { exact: true }).click()
  await page.getByLabel("Treasury", { exact: true }).fill("30")
  await page.getByRole("button", { name: "Open game", exact: true }).click()
  await page.getByRole("button", { name: /^Open game for/ }).click()
  await raceErrorModal(page, "Your game is open")
  await page.getByRole("button", { name: "Copy link", exact: true }).last().click()
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()))
  console.log(`[close-qa] game opened: ${link.toString()}`)
  await page.goto(link.pathname + link.hash)

  for (let attempt = 1; ; attempt++) {
    await expect(page.getByTestId("doubler-play")).toBeEnabled({ timeout: FLOW_TIMEOUT })
    await page.getByTestId("doubler-play").click()
    await page.getByTestId("doubler-heads").click()
    await page.getByRole("button", { name: /^Flip heads for/ }).click()
    const verdict = page.getByTestId("doubler-verdict")
    await expect(verdict).toBeVisible({ timeout: 12 * FLOW_TIMEOUT })
    const won = /won/i.test((await verdict.textContent()) ?? "")
    console.log(`[close-qa] flip ${attempt}: ${won ? "won" : "lost"}`)
    await page.getByRole("button", { name: "Close" }).first().click()
    if (!won) break
    expect(attempt).toBeLessThan(6)
  }

  await expect(page.getByTestId("doubler-settle")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await page.getByTestId("doubler-settle").click()
  await expect(page.getByTestId("doubler-expire-wait")).toBeVisible({ timeout: FLOW_TIMEOUT })
  const pot = dollars(await page.getByTestId("doubler-pot").textContent())
  const before = await treasury(page)
  console.log(`[close-qa] lost flip settled: pot ${pot}, treasury ${before}`)

  // 48 hours on the chain's clock, which the button reads.
  const lastBlockBeforeWarp = await rpc<number>(
    process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
    "node_getBlockNumber",
  )
  await warpChainBy(HOURS_48 + 120)
  await finalizeWarp(lastBlockBeforeWarp)
  // The wallet caps a tx's expiration at its own clock plus the tx lifetime, so the page's clock moves with the chain.
  await page.clock.install({ time: (await chainNow()) * 1000 + 30_000 })
  await page.reload()
  await expect(page.getByTestId("doubler-expire")).toBeVisible({ timeout: FLOW_TIMEOUT })
  await page.getByTestId("doubler-expire").click()
  // The pot joins the treasury, which seeds a fresh pot from it.
  await expect
    .poll(() => treasury(page), { timeout: FLOW_TIMEOUT })
    .toBeGreaterThan(before)
  const after = await treasury(page)
  console.log(`[close-qa] pot moved into the treasury: treasury ${before} -> ${after}`)

  await page.getByTestId("doubler-withdraw").click()
  await page.getByLabel("Amount", { exact: true }).fill(String(after))
  await page.getByTestId("doubler-withdraw-confirm").click()
  await expect.poll(() => treasury(page), { timeout: FLOW_TIMEOUT }).toBe(0)
  console.log(`[close-qa] treasury of ${after} withdrawn`)
})
