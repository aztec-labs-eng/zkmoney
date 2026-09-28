/**
 * Sandbox L2 block ticker. `aztec start --local-network` mines a block only when
 * a tx lands — it has no continuous sequencer — so L1→L2 messages (SIPA sweeps,
 * bridge deposits, withdrawal finalizations) never ripen on their own and a
 * deposit can sit "swept but not credited" indefinitely. This keeps the chain
 * moving by submitting one empty tx per tick, the same trick `fundSipaSandbox.ts`
 * uses after a funding, so the browser/UI deposit flows work without a CLI.
 *
 * Usage: pnpm sandbox:drive-blocks   (Ctrl-C to stop)
 *   DRIVE_INTERVAL_MS (default 10000), AZTEC_NODE_URL (default http://localhost:8080)
 *   DRIVE_BLOCKS_COUNT=N: one-shot — drive N blocks and exit (e2e specs advance the
 *   chain clock deterministically under --no-ticker sandboxes).
 */
import { sendEmptyTxs } from "@obsidion/sdk"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"

const NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
const INTERVAL_MS = Number(process.env.DRIVE_INTERVAL_MS || 10_000)
const COUNT = Number(process.env.DRIVE_BLOCKS_COUNT || 0)

async function main(): Promise<void> {
  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(NODE_URL)
  if (COUNT > 0) {
    try {
      await sendEmptyTxs(wallet, from, COUNT, paymentMethod)
      console.log(`[drive-blocks] drove ${COUNT} block(s), exiting`)
    } finally {
      await wallet.stop?.()
    }
    return
  }
  console.log(`[drive-blocks] ticking every ${INTERVAL_MS}ms against ${NODE_URL} (Ctrl-C to stop)`)
  let n = 0
  try {
    for (;;) {
      try {
        await sendEmptyTxs(wallet, from, 1, paymentMethod)
        console.log(`[drive-blocks] +1 block (${++n} this run)`)
      } catch (e) {
        console.warn("[drive-blocks] tick failed:", e instanceof Error ? e.message : e)
      }
      await new Promise((r) => setTimeout(r, INTERVAL_MS))
    }
  } finally {
    await wallet.stop?.()
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : e)
  process.exit(1)
})
