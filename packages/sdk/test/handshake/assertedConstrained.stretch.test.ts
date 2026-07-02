/**
 * Stretch unit of the HandshakeRegistry spike (docs/plans/2026-07-01-001, R8): does AssertedToken
 * behave like leg 1 when its deliveries are flipped to `onchain_constrained`?
 *
 * SKIPPED by default — requires a locally modified oxide contract. To run:
 *
 *   1. Flip `MessageDelivery::onchain_unconstrained()` → `onchain_constrained()` in BOTH:
 *      - `vendor/oxide/noir-projects/asserted_token_contract/src/delivery.nr` (`deliver_note`)
 *      - `vendor/oxide/noir-projects/asserted_token_contract/src/main.nr` (the TransferEvent
 *        `deliver_to` in `transfer_private_to_private`)
 *   2. `./scripts/build_contracts.sh -contract asserted_token_contract`
 *   3. `cd packages/contracts && pnpm build`
 *   4. `cd packages/sdk && RUN_STRETCH=1 pnpm vitest run test/handshake/assertedConstrained.stretch.test.ts`
 *   5. Revert the oxide edits and the regenerated artifacts (nothing lands).
 *
 * Pass = the fresh recipient on PXE B discovers the TEE-attested transfer AND its TransferEvent
 * via pure sync (no registerSender, no offchain message) — leg 1 semantics on the production
 * token, from the very first payment. With only the note flipped (event left unconstrained), the
 * FIRST payment's event stays undiscoverable by sync: its tag derivation reads committed
 * handshake state, which the same tx's bootstrap has not committed yet, so it falls back to
 * legacy sender-scoped tags (observed 2026-07-02). A discovery failure here is a *result* to
 * record in the evaluation, not a bug to debug.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { AssertedTokenContract, type TransferEvent } from "@obsidion/contracts"
import { ContractService } from "../../src/index.js"
import { TIMEOUT } from "../utils/index.js"
import { bringUpAssertedTokenSpike, type AssertedTokenSpike } from "./assertedTokenBringUp.js"

const FUND_HUMAN = "100"
const SEND_HUMAN = "25"

const runStretch = process.env.RUN_STRETCH === "1"

let spike: AssertedTokenSpike
let sendRaw: bigint

async function discoveredEventCount(): Promise<number> {
  const currentBlock = await spike.node.getBlockNumber()
  const events = await spike.walletB.getPrivateEvents<TransferEvent>(
    AssertedTokenContract.events.TransferEvent,
    {
      contractAddress: spike.recipientTokenService.tokenAddress!,
      fromBlock: BlockNumber(1),
      toBlock: BlockNumber(currentBlock + 1),
      scopes: [spike.recipient.getAddress()],
    },
  )
  return events.filter(
    ({ event }) =>
      event.to.toString() === spike.recipient.getAddress().toString() &&
      BigInt(event.amount) === sendRaw,
  ).length
}

describe.skipIf(!runStretch)("stretch: AssertedToken with onchain_constrained delivery", () => {
  beforeAll(async () => {
    // Constrained delivery routes through the HandshakeRegistry — the bring-up publishes it
    // before any send (under the flip even the deploy/claim sends need it).
    spike = await bringUpAssertedTokenSpike({
      fundHuman: FUND_HUMAN,
      publishHandshakeRegistry: true,
    })
    sendRaw = await spike.recipientTokenService.parseAmount(SEND_HUMAN)
  }, TIMEOUT * 2)

  // createFreshAccount re-points the global ContractService singleton (see helpers.ts); reset it
  // so nothing leaks into later files in the shared vitest worker.
  afterAll(() => {
    ContractService.resetInstance()
  })

  it(
    "fresh recipient discovers the constrained TEE-attested transfer via pure sync",
    async () => {
      const transfer = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      await transfer.txPromise

      // Leg-1 semantics on the production token: no registerSender, no offchain message —
      // the handshake bootstrapped inside the sender's tx is all discovery needs. TEE
      // validate_note runs at discovery time (proven to work under sync in leg 2).
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(sendRaw)

      // Load-bearing for the product: the TransferEvent feeds the wallet's incoming-transfer
      // flow. With BOTH deliveries constrained, the first payment's event is discovered too
      // (the in-tx bootstrap covers it; per the vendored e2e it may sit on a separate handshake
      // secret in the bootstrap tx, which does not affect discoverability).
      expect(await discoveredEventCount()).toBe(1)

      // Second transfer rides the now-committed handshake; both events are visible.
      const transfer2 = await spike.senderTokenService.sendToken(
        spike.recipient.getAddress(),
        SEND_HUMAN,
        { userAccount: spike.sender, resolveSpendMetadata: spike.senderResolver },
      )
      await transfer2.txPromise
      expect(await spike.recipientTokenService.getBalance(spike.recipient)).toBe(sendRaw * 2n)
      expect(await discoveredEventCount()).toBe(2)
    },
    TIMEOUT,
  )
})
