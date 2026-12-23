/**
 * aztec-relay for a suite's own ClaimFPC: a relayer that releases burns, the relay balance the FPC's
 * requests draw on, and what a rail needs to sponsor a burn to L1.
 */
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"

import {
  OXIDE_WITHDRAW_SELECTOR,
  byAnyEntry,
  relayEntry,
  relayForwarderEntries,
  type ClaimFpcWhitelistEntry,
} from "../../../src/feePaymentMethod/index.js"
import { readRelayReceipt, type RequestedRelay } from "../../../src/relay/index.js"
import type { WithdrawalOptions } from "../../../src/services/withdrawal/planWithdrawal.js"
import { sendEmptyTx } from "../../../src/utils/helper.js"
import type { OxideTokenSandbox } from "../oxide/oxideTokenSandbox.js"
import { depositRelayBalance, setupRelay, type RelayFixture } from "../relay/relayFixture.js"
import { readExitOffer } from "../relay/sponsoredExit.js"
import { routeEnclave } from "../tee/sandboxEnclave.js"
import { getClaimFPCArtifact } from "./claimFpcFixture.js"

/** The relayer's tries at one release. It retries a failed one after a backoff that starts at a second. */
const RELEASE_TRIES = 4

/** What sends the txs that fund and step the relay. */
type RelayAdmin = Pick<OxideTokenSandbox, "wallet" | "accounts" | "sponsoredFeePaymentMethod">

/** Deploys aztec-relay on `sandbox`'s chain. Its relayer releases burns, co-signed by the sandbox's enclave. */
export async function setupRelease(sandbox: OxideTokenSandbox): Promise<RelayFixture> {
  const relay = await setupRelay(
    sandbox.wallet,
    sandbox.accounts[0]!,
    sandbox.sponsoredFeePaymentMethod,
    { enclaveUrl: routeEnclave(sandbox.enclave) },
  )
  // A relayer skips the requests mined before its first poll.
  await relay.pollRelayer()
  return relay
}

/** A rail's policy when its batches burn to L1: any call, the FPC's relay forwarders, and the release. */
export async function releaseRailEntries(
  relay: Pick<RelayFixture, "oxideWithdrawer">,
): Promise<ClaimFpcWhitelistEntry[]> {
  return [
    byAnyEntry(),
    ...(await relayForwarderEntries(await getClaimFPCArtifact())),
    relayEntry(relay.oxideWithdrawer, OXIDE_WITHDRAW_SELECTOR, RELAY_GAS_LIMITS.WITHDRAWAL_CAP),
  ]
}

/** Gives `app` a relay balance of `amount` AZTEC on `relay`'s ledger, which its relay requests draw on. */
export async function fundRelayBalance(
  sandbox: RelayAdmin,
  relay: RelayFixture,
  app: AztecAddress,
  amount: bigint,
): Promise<void> {
  const credit = await depositRelayBalance(relay, sandbox.wallet, app, amount)
  await relay.ledger.methods.credit(credit.app, credit.amount, credit.messageLeafIndex).send({
    from: sandbox.accounts[0]!.getAddress(),
    fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod },
  })
}

/** The sandbox's payout to a burn's recipient, released through `relay` at the L1 fees of the call. */
export async function releasedWithdrawal(
  sandbox: Pick<OxideTokenSandbox, "node" | "withdrawal" | "portalDomain">,
  relay: Pick<RelayFixture, "l1" | "oxideWithdrawer">,
): Promise<WithdrawalOptions> {
  return {
    tuple: { ...sandbox.withdrawal.tuple, oxideWithdrawer: relay.oxideWithdrawer },
    executorPayout: sandbox.withdrawal.executorPayout,
    release: await readExitOffer(sandbox.node, relay.l1, sandbox.portalDomain),
  }
}

/** Steps `relay`'s relayer until it ran `request` on L1. */
export async function runRelease(
  sandbox: RelayAdmin,
  relay: Pick<RelayFixture, "l1" | "executor" | "pollRelayer">,
  { requestId }: Pick<RequestedRelay, "requestId">,
): Promise<void> {
  for (let tried = 0; tried < RELEASE_TRIES; tried++) {
    if (tried > 0) {
      await sendEmptyTx(sandbox.wallet, sandbox.accounts[0]!, sandbox.sponsoredFeePaymentMethod)
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (tried - 1)))
    }
    await relay.pollRelayer()
    if (await readRelayReceipt(relay.l1, relay.executor, requestId)) return
  }
  throw new Error(`the relayer did not run relay request ${requestId}`)
}
