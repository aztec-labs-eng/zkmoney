/**
 * The fake L2 the pipeline suites run on, held to a real sandbox: each node read the pipeline makes,
 * sent to the sandbox node and to the fake given the same history, answers the same. The `SIPA`
 * event read needs a sponsored broadcast, so the SIPA rows e2e covers it on the sandbox. The fake
 * answers the spent lookup per message hash, and the sdk's `sipaDepositsConsumed.sandbox.test.ts`
 * holds the real lookup to the token contract.
 *
 * Requires a running sandbox (`pnpm sandbox:up`). Run:
 *   pnpm --dir packages/front-core test:e2e:fake-l2
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec-labs/aztec.js/messaging"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import type { Hex } from "viem"
import {
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { FakeL2 } from "../oxide/pipeline/fakeL2"

let sandbox: OxideTokenSandbox
let deposit: FrozenDepositDescriptor
const fake = new FakeL2()

/** Both nodes, the sandbox's first. */
const nodes = () => [sandbox.node, fake.node]

const ready = (messageKey: string) =>
  Promise.all(nodes().map((node) => isL1ToL2MessageReady(node as never, Fr.fromString(messageKey))))

beforeAll(async () => {
  sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1" })
  deposit = await sandbox.fundPrivateBalance({ amount: 40n, claimSender: sandbox.accounts[0]! })
  fake.settle(deposit.messageKey as Hex)
}, 900_000)

afterAll(async () => {
  await sandbox?.wallet.stop?.()
})

describe("the fake L2 against the sandbox", () => {
  it("reads a message no block holds as not ready", async () => {
    expect(await ready(Fr.random().toString())).toEqual([false, false])
  })

  it("reads a deposit's message as ready once a block holds it", async () => {
    expect(await ready(deposit.messageKey)).toEqual([true, true])
  })

  it("reads a fresh lease at the node's head, and a plain lease at the anchor it holds", async () => {
    const head = Number(await sandbox.node.getBlockNumber())
    fake.block = head
    for (const wallet of [sandbox.wallet, fake.wallet]) {
      const fresh = await wallet.atAnchor(async () => undefined, { fresh: true })
      fake.block = head + 1
      const held = await wallet.atAnchor(async () => undefined)
      expect(fresh.anchorBlock).toBeGreaterThanOrEqual(head)
      expect(held.anchorBlock).toBe(fresh.anchorBlock)
    }
  })
})
