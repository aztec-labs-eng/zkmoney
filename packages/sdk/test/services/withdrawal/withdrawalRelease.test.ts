/**
 * A burn's release as a relay request: the L1 call aztec-relay's relayer runs, and the request the burn's own tx
 * makes through the ClaimFPC, which must cost the same before and after the enclave signs.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { OXIDE_WITHDRAW_SELECTOR, decodeWithdrawArgs } from "@aztec-relay/oxide/withdraw_args.js"
import { maxCost, splitCalldata, toRelayRequest } from "@aztec-relay/relay-lib"
import { decodeExecutorRelayerPayload } from "@obsidion/l1-contracts/executor.js"
import type { WithdrawOperation } from "@oxide/oxide-client/l2_operations.js"
import { buildSimulationFinalizationData } from "@oxide/oxide-client/submitted_withdrawal.js"
import { describe, expect, it } from "vitest"

import { priceRelay } from "../../../src/relay/relayQuote.js"
import { relayDeadline } from "../../../src/relay/relayRequest.js"
import { planSponsoredRelays } from "../../../src/relay/sponsoredRelays.js"
import {
  buildWithdrawalRelease,
  withdrawalReleaseCall,
  withdrawalReleaseMessage,
  withdrawalReleaseRelay,
  withdrawalReleases,
  type ReleaseTerms,
} from "../../../src/services/withdrawal/withdrawalRelease.js"
import {
  CHAIN_NOW,
  FPC,
  JAR,
  PORTAL,
  WITHDRAWER,
  deployment,
  inputs,
  quote,
  signed,
  sponsor,
  wallet,
} from "./releaseFixtures.js"

const GAS_LIMIT = 300_000n
const burn: WithdrawOperation = {
  kind: "withdraw",
  from: AztecAddress.fromBigIntUnsafe(20n),
  executor: EthAddress.fromString(`0x${"e0".repeat(20)}`),
  userPayload: Buffer.from("ab".repeat(180), "hex"),
  amount: 1_000n * 10n ** 18n,
  proverTip: 0n,
}
const sizing = buildSimulationFinalizationData(burn)
const final = signed(sizing)

const release = (terms: ReleaseTerms = { gasLimit: GAS_LIMIT }, rail = sponsor) =>
  buildWithdrawalRelease(wallet, rail, deployment, burn, quote, terms)

/** What the ledger debits for the release of `data`: aztec-relay's own formula. */
const ledgerCost = (data = final, latency?: { tip: bigint; deadline: bigint }) => {
  const { selector, args } = splitCalldata(withdrawalReleaseCall(deployment, data).data)
  const price = priceRelay(inputs, { waitsForProof: true, withLatencyTip: latency !== undefined })
  return maxCost(
    toRelayRequest(FPC, {
      target: WITHDRAWER,
      selector,
      args,
      preconditionMessage: withdrawalReleaseMessage(deployment.domain, data),
      gasLimit: GAS_LIMIT,
      ...price,
      deadline: relayDeadline(CHAIN_NOW),
      latencyTip: latency?.tip ?? 0n,
      latencyDeadline: latency?.deadline ?? 0n,
      salt: `0x${"00".repeat(32)}`,
    }),
  )
}

describe("withdrawalReleaseCall", () => {
  it("calls the OxideWithdrawer with what aztec-relay's relayer decodes", () => {
    const call = withdrawalReleaseCall(deployment, final)
    const { selector, args } = splitCalldata(call.data)
    expect(call.to).toBe(WITHDRAWER)
    expect(selector).toBe(OXIDE_WITHDRAW_SELECTOR)
    const { portal, finalizationData, relayerPayload } = decodeWithdrawArgs(args)
    expect(portal.toLowerCase()).toBe(PORTAL.toLowerCase())
    expect(finalizationData).toEqual(final)
    // An executor pays the release's tip to this address: an old burn's tip goes to the fee jar.
    expect(decodeExecutorRelayerPayload(relayerPayload).tipRecipient).toEqual(
      EthAddress.fromString(JAR),
    )
  })
})

describe("buildWithdrawalRelease", () => {
  it("charges the batch the same before and after the enclave signs", () => {
    const built = release()
    expect(built.charge).toBe(ledgerCost())
    expect(built.requested(sizing).maxCost).toBe(built.charge)
    expect(built.requested(final).maxCost).toBe(built.charge)
  })

  it("carries one request per finalization data, however often its call is built", async () => {
    const built = release()
    expect(built.requested(final)).toEqual(built.requested(final))
    expect(built.requested(final).requestId).not.toBe(built.requested(sizing).requestId)
    const [first] = (await built.call(final).request()).calls
    const [again] = (await built.call(final).request()).calls
    expect(again!.args).toEqual(first!.args)
    // Two burns of one batch make two requests, even with the same route and amount.
    expect(release().requested(final).requestId).not.toBe(built.requested(final).requestId)
  })

  it("rides the batch as the FPC's relay call of its rail, the same before and after signing", async () => {
    const built = release()
    const [simulated] = (await built.call(sizing).request()).calls
    const [sent] = (await built.call(final).request()).calls
    expect(sent!.to).toEqual(FPC)
    expect(sent!.name).toMatch(/^relay_\d+_fields$/)
    expect(sent!.selector).toEqual(simulated!.selector)
    expect(sent!.args[0]!.toBigInt()).toBe(BigInt(sponsor.railId))
    expect(sent!.args).not.toEqual(simulated!.args)
  })

  it("dates the request at the latest deadline the ledger takes", () => {
    expect(release().requested(final).deadline).toBe(relayDeadline(CHAIN_NOW))
  })

  it("adds a latency tip to the charge, with the gas its claim adds", () => {
    const latency = { tip: 7n * 10n ** 18n, deadline: CHAIN_NOW + 1_200n }
    const tipped = release({ gasLimit: GAS_LIMIT, latency })
    expect(tipped.charge).toBe(ledgerCost(final, latency))
    expect(tipped.charge).toBeGreaterThan(release().charge + latency.tip)
  })

  it("refuses with feesTooHigh while L1 fees are above the rail's caps", () => {
    const cheap = { ...sponsor, maxAztecPerGas: 1n }
    expect(() => release({ gasLimit: GAS_LIMIT }, cheap)).toThrowError(
      expect.objectContaining({ code: "sponsorship.feesTooHigh" }),
    )
  })

  it("refuses a release its rail relays no call for", () => {
    const elsewhere = { ...deployment, oxideWithdrawer: PORTAL }
    expect(() =>
      buildWithdrawalRelease(wallet, sponsor, elsewhere, burn, quote, { gasLimit: GAS_LIMIT }),
    ).toThrowError(
      expect.objectContaining({ name: "ClaimFpcRelayRefusedError", reason: "notWhitelisted" }),
    )
  })
})

describe("withdrawalReleaseRelay", () => {
  it("requests the same release again, waiting on the message of the burn's tx", async () => {
    const burnTx = TxHash.random()
    const relay = withdrawalReleaseRelay(deployment, final, burnTx, {
      gasLimit: GAS_LIMIT,
      attempt: 1,
    })
    expect(relay.call).toEqual(withdrawalReleaseCall(deployment, final))
    expect(relay.precondition).toEqual({
      message: withdrawalReleaseMessage(deployment.domain, final),
      tx: burnTx,
    })
    // The second request offers more gas than the first, which expired unrun.
    const { charge } = await planSponsoredRelays(sponsor, quote, [relay])
    expect(charge).toBeGreaterThan(ledgerCost())
  })
})

describe("withdrawalReleases", () => {
  it("refuses a withdrawal that no relayer would release", () => {
    const released = { ...burn, release: release() }
    expect(withdrawalReleases([released])).toEqual([released.release])
    expect(() => withdrawalReleases([released, burn])).toThrowError(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})
