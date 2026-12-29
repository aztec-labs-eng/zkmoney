import { writeFileSync } from "node:fs"
import { suiteHandle } from "@obsidion/e2e-harness/suite-client"
import { test, type Page } from "../support/test"
import {
  addVirtualAuthenticator,
  afterOnePrompt,
  continueSignIn,
  FLOW_TIMEOUT,
  releaseWalletStores,
  wipeBrowserData,
} from "../support/browser"
import { mineBlocks } from "../support/chain"
import { onboard } from "../support/onboarding"
import { depositIntoWallet } from "../support/wallet"

/**
 * Times a signed-in wallet's boot under a fixed delay on each backend's requests. The world answers
 * in milliseconds, so the delay stands in for a user's round trip to the L2 node, the L1 RPC and the
 * zk.money services. Each scenario is `name:nodeMs:l1Ms:servicesMs`. A reload keeps the wallet's
 * stored data. A fresh device wipes it and signs in again, so the deposit replay runs in full.
 *
 * Run with `E2E_BENCH=1 scripts/run_test.sh e2e/bench/reload-latency.bench.ts`.
 *
 * Each boot also counts PXE syncs and anchor moves up to `settled`. An anchor move makes the next
 * reads run note discovery again. The counts come from the PXE's own block-synchronizer log, which
 * a default build leaves out. Build the wallet with it first, from the repository root, past the
 * build cache: `WALLET_DIST_HASH=disabled-cache PXE_LOG_LEVEL="info;debug:pxe:block_synchronizer"
 * ./bootstrap.sh wallet_dist`.
 *
 * The world mints a block only when asked, so its chain stands still unless the bench moves it.
 * `BENCH_BLOCKS_BEFORE` mines that many blocks before each boot, as for a wallet closed while the
 * chain went on. `BENCH_BLOCK_EVERY_MS` mines one block at that interval until the boot settles.
 * Each block moves chain time one 72 s slot, and about 1200 blocks put day-scoped values out of
 * step (`CHAIN_MINE_INTERVAL_MS` in `../support/chain.ts`), so keep a run's total under that.
 */
const RUNS = Number(process.env.BENCH_RUNS ?? 5)
if (!Number.isInteger(RUNS) || RUNS < 1) throw new Error("BENCH_RUNS is not a whole number above 0")
const SCENARIOS = (
  process.env.BENCH_SCENARIOS ?? "none:0:0:0,l2:150:0:0,l1:0:150:0,all:150:150:150"
)
  .split(",")
  .map((spec) => {
    const [name, ...delays] = spec.split(":")
    if (!name || delays.length !== 3 || !delays.every((ms) => /^\d+$/.test(ms)))
      throw new Error(`BENCH_SCENARIOS entry "${spec}" is not name:nodeMs:l1Ms:servicesMs`)
    const [node, l1, services] = delays.map(Number) as [number, number, number]
    return { name, node, l1, services }
  })
const MODES = (process.env.BENCH_MODES ?? "reload,fresh").split(",")
for (const mode of MODES)
  if (mode !== "reload" && mode !== "fresh")
    throw new Error(`BENCH_MODES has "${mode}"; the modes are reload and fresh`)
const BOOT_TIMEOUT_MS = 300_000
const BLOCKS_BEFORE = wholeNumber("BENCH_BLOCKS_BEFORE")
// One mine request makes at most 10 blocks.
if (BLOCKS_BEFORE > 10)
  throw new Error("BENCH_BLOCKS_BEFORE is above 10, the most blocks one request mines")
const BLOCK_EVERY_MS = wholeNumber("BENCH_BLOCK_EVERY_MS")

type Host = "node" | "l1" | "services"
const HOSTS: Record<string, Host> = {
  "node.e2e.invalid": "node",
  "node-alias.e2e.invalid": "node",
  "l1.e2e.invalid": "l1",
}

/** Page-clock times of one boot, and the requests it sent to each backend. */
type Boot = {
  balanceShown?: number
  firstBalance?: number
  depositsReplayed?: number
  settled?: number
  /** PXE syncs and anchor moves before `settled`, when the build logs them. */
  syncs?: number
  anchorMoves?: number
  requests: Record<Host, number>
}

/** The block synchronizer's lines for a sync and for an anchor move. */
const PXE_SYNC = /Syncing PXE with the node/
const ANCHOR_MOVE = /Updated pxe last block to \d+/
const SETTLED = /\[boot\] balance settled at/

test.skip(!process.env.E2E_BENCH, "a benchmark; set E2E_BENCH=1 to run it")

test("bench: boot time under backend latency", async ({ context, page }) => {
  test.setTimeout(4 * 3_600_000)
  await addVirtualAuthenticator(context, page)
  await onboard(page, suiteHandle("bench"), FLOW_TIMEOUT)
  await depositIntoWallet(page, 10n)

  const delay: Record<Host, number> = { node: 0, l1: 0, services: 0 }
  let requests: Record<Host, number> = { node: 0, l1: 0, services: 0 }
  // Registered after the world's routes, so it runs first and hands each request on to them.
  await context.route(/^http:\/\/[a-z0-9-]+\.e2e\.invalid|\/svc\//, async (route) => {
    const host = HOSTS[new URL(route.request().url()).host] ?? "services"
    if (route.request().method() !== "OPTIONS") requests[host] += 1
    if (delay[host]) await new Promise((r) => setTimeout(r, delay[host]))
    await route.fallback()
  })
  await page.addInitScript(recordBoot)
  // Console events arrive in order, so counting stops at the page's own `settled` line.
  let pxe = { syncs: 0, anchorMoves: 0, settled: false }
  page.on("console", (message) => {
    const line = message.text()
    if (pxe.settled) return
    if (SETTLED.test(line)) pxe.settled = true
    else if (PXE_SYNC.test(line)) pxe.syncs += 1
    else if (ANCHOR_MOVE.test(line)) pxe.anchorMoves += 1
  })

  const results: Array<{ mode: string; scenario: string; run: number } & Boot> = []
  for (const mode of MODES) {
    for (const scenario of SCENARIOS) {
      Object.assign(delay, scenario)
      for (let run = 0; run <= RUNS; run++) {
        // An open wallet wakes on each mined block and syncs to it, so the last boot's page goes
        // before the chain moves, and its work stays out of this boot's counts.
        const url = page.url()
        await releaseWalletStores(page)
        if (BLOCKS_BEFORE) await mineBlocks(BLOCKS_BEFORE)
        requests = { node: 0, l1: 0, services: 0 }
        pxe = { syncs: 0, anchorMoves: 0, settled: false }
        const stopMining = mineEvery(BLOCK_EVERY_MS)
        let times: Omit<Boot, "requests">
        try {
          if (mode === "fresh") {
            await wipeBrowserData(context, page)
            await page.goto("/enter")
            await continueSignIn(page, BOOT_TIMEOUT_MS)
            await afterOnePrompt(page, page.getByText(/^(Balance|Main account)$/i), BOOT_TIMEOUT_MS)
          } else {
            await page.goto(url)
          }
          times = await settledBoot(page)
        } finally {
          await stopMining()
        }
        const logged = pxe.syncs > 0 && { syncs: pxe.syncs, anchorMoves: pxe.anchorMoves }
        const boot = { ...times, ...logged, requests }
        // Run 0 warms the browser's caches after the delay changed; it is not kept.
        if (run > 0) results.push({ mode, scenario: scenario.name, run, ...boot })
        console.log(`[bench] ${mode} ${scenario.name} #${run} ${JSON.stringify(boot)}`)
      }
    }
  }
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 2))
})

/** Mines one block every `ms`, one at a time. The returned stop waits out a mine in flight. */
function mineEvery(ms: number): () => Promise<void> {
  if (!ms) return async () => {}
  let mining = Promise.resolve()
  const timer = setInterval(() => {
    mining = mining.then(() => mineBlocks(1)).catch(console.warn)
  }, ms)
  return async () => {
    clearInterval(timer)
    await mining
  }
}

function wholeNumber(name: string): number {
  const value = Number(process.env[name] ?? 0)
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} is not a whole number`)
  return value
}

async function settledBoot(page: Page): Promise<Omit<Boot, "requests">> {
  await page.waitForFunction(
    () => {
      const boot = (window as { bench?: Boot }).bench
      return boot?.balanceShown !== undefined && boot.settled !== undefined
    },
    null,
    { timeout: BOOT_TIMEOUT_MS },
  )
  return page.evaluate(() => (window as unknown as { bench: Omit<Boot, "requests"> }).bench)
}

/** Runs in the page: stamps the first balance on screen and the boot's milestone logs. */
function recordBoot() {
  const boot: Partial<Boot> = {}
  ;(window as { bench?: Partial<Boot> }).bench = boot
  const marks: Array<[RegExp, keyof Boot]> = [
    [/\[boot\] firstBalance at/, "firstBalance"],
    [/\[boot\] depositsReplayed at/, "depositsReplayed"],
    [/\[boot\] balance settled at/, "settled"],
  ]
  const log = console.log
  console.log = (...args: unknown[]) => {
    const line = String(args[0])
    for (const [pattern, key] of marks)
      if (boot[key] === undefined && pattern.test(line)) boot[key] = performance.now() as never
    log(...args)
  }
  new MutationObserver((_, observer) => {
    const node = document.querySelector('[data-testid="wallet-balance"]')
    if (!node?.textContent || node.textContent === "—") return
    boot.balanceShown = performance.now()
    observer.disconnect()
  }).observe(document, { subtree: true, childList: true, characterData: true })
}
