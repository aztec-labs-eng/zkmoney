/**
 * Phase 2b — broadcast the v4 exit's L1 operations and let a relayer execute them.
 *
 * The v4 phase runs in a version-pinned subprocess and can only PROVE; the broadcast is a v5
 * transaction, so the payload crosses the tree boundary through the handoff file — the same
 * emit → broadcast split oxide's own migration runner uses. This proves the channel, not the app
 * wiring: `broadcastExitOperation.ts` is React Native code Node cannot import, and it is covered
 * by its own unit tests plus the device smoke.
 *
 * The assertion is deliberately downstream of the relayer. That the ERC20 arrives at the bound
 * recipient having been executed by someone else is the whole property under test; asserting the
 * broadcast receipt would prove only that we published something.
 */
import { describe, it, expect, beforeAll } from "vitest"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createPublicClient, http, type Address } from "viem"
import { foundry } from "viem/chains"
import { EthAddress } from "@aztec/foundation/eth-address"
import { L1_RPC_URL } from "@obsidion/core/constants"

import { erc20BalanceOf, EXIT_RECIPIENT_ADDRESS } from "./oxideStackHarness"

const HANDOFF = process.env.MIGRATION_ASSERTED_HANDOFF
const BROADCAST = process.env.MIGRATION_BROADCAST === "1"
// A relayer poll cycle plus an L1 inclusion, with slack for a cold sqlite index.
const EXECUTION_TIMEOUT_MS = 240_000
const POLL_MS = 3_000

interface EmittedOperation {
  target: string
  payoutToken: string
  calldata: string
}

describe.runIf(BROADCAST && !!HANDOFF)("v4 exit — broadcast + relayer execution", () => {
  let handoff: Record<string, unknown>

  beforeAll(() => {
    if (!existsSync(HANDOFF!)) throw new Error(`handoff not found at ${HANDOFF}`)
    handoff = JSON.parse(readFileSync(HANDOFF!, "utf8"))
  })

  it(
    "broadcasts each operation and the ERC20 lands at the bound recipient",
    async () => {
      const operations = (handoff.exitL1Operations ?? []) as EmittedOperation[]
      expect(operations.length).toBeGreaterThan(0)

      const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL.LOCAL) })
      const token = handoff.testToken as Address
      const before = BigInt(handoff.exitBalanceBefore as string)
      // Only the note legs ride the operations; the deposit refunds already landed on L1 in the
      // v4 phase, and `before` was captured after them.
      const expected = BigInt(handoff.broadcastAmount as string)

      // Nothing has moved yet — the v4 phase only proved and encoded.
      expect(await erc20BalanceOf(publicClient, token, EXIT_RECIPIENT_ADDRESS)).toBe(before)

      const { broadcastOperations } = await import("./broadcastOperations")
      await broadcastOperations(
        operations.map((op) => ({
          target: EthAddress.fromString(op.target),
          payoutToken: EthAddress.fromString(op.payoutToken),
          calldata: Buffer.from(op.calldata.replace(/^0x/, ""), "hex"),
        })),
      )

      // Point of no return: the operations are published, so the phase is no longer repeatable —
      // its opening "nothing has moved yet" check would fail on a re-run. Mark before asserting
      // anything downstream. The recipient's balance can't serve as the marker: the later reclaim
      // phase deposits it into the v5 portal and drains the recipient back to zero.
      writeFileSync(
        HANDOFF!,
        JSON.stringify({ ...handoff, broadcastExecutedAt: new Date().toISOString() }, null, 2),
      )

      // Now wait on the relayer. A timeout here is the liveness failure the design accepts, so it
      // reports as "nothing executed" rather than as a broken broadcast.
      const deadline = Date.now() + EXECUTION_TIMEOUT_MS
      let landed = before
      while (Date.now() < deadline) {
        landed = await erc20BalanceOf(publicClient, token, EXIT_RECIPIENT_ADDRESS)
        if (landed - before >= expected) break
        await new Promise((r) => setTimeout(r, POLL_MS))
      }
      expect(
        landed - before,
        "no relayer executed the broadcast operations — is the relayer running with l1-operations?",
      ).toBe(expected)
    },
    EXECUTION_TIMEOUT_MS + 60_000,
  )
})
