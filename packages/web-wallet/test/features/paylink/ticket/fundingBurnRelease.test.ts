// @vitest-environment node
// The release request hashes its selectors in one realm, which jsdom splits.
/**
 * What a golden ticket's funding burn carries on the voucher rail that pays for its release, and
 * when that rail, or the address it would pay, refuses it.
 */
import { afterEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { fixed, type PendingRegistrationRecord } from "@obsidion/front-core"
import type { ClaimSponsorContext } from "@obsidion/sdk"
import { registrationSlice } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { EXECUTOR, EXECUTOR_TUPLE } from "../../../support/executor"
import { assignReads } from "../../../support/fakeReads"
import { closeTestSession } from "../../../support/page"
import {
  dai,
  pendingRecord,
  seedRegistration,
  seedRegistrationRail,
  SIPA,
  ticketBoundTerms,
} from "../../../support/registrationFixtures"
import { openTestSession } from "../../../support/session"
import { l1Reads, relaySponsor } from "../../../support/relayBatches"
import {
  OXIDE_WITHDRAWER,
  portalDomain,
  releaseL1,
  releaseNode,
} from "../../../support/releaseReads"

const PORTAL = `0x${"70".repeat(20)}`
const FACTORY = `0x${"fa".repeat(20)}` as Address
const TUPLE = {
  ...EXECUTOR_TUPLE,
  portal: PORTAL,
  l2Token: `0x${"11".repeat(32)}`,
  oxideWithdrawer: OXIDE_WITHDRAWER,
  registrationSIPAFactory: FACTORY,
}
const FEE = WITHDRAWAL_FEES.dai!
/** The link's note, well above any burn here. */
const NOTE = dai(20)
/** The tip the signup's review committed for a faster burn. */
const TIP = dai(0.3)
/** The 0.5 sweep fee and the remainder the sweep bridges back. */
const SIPA_TARGET = dai(0.51)
/** Where a faster burn lands: its checkpoint, and a standard proof 45 minutes after the node's clock. */
const FASTER = { checkpointIndex: 3, standardAt: 2_000_000_000 + 2_700 }
/** The deployed voucher rail's shape: it takes no latency tip. */
const VOUCHER = relaySponsor({ railId: 2 })
/** A voucher rail that takes a faster burn's latency tip. */
const TIPPED_VOUCHER = relaySponsor({ railId: 2, maxLatencyTip: 400n * 10n ** 18n })

/**
 * The funding burn of a ticket signup whose review committed `TIP`, on `rail`. `over`: the record's
 * other fields. `minter`: the factory its address's deposit record names.
 */
async function slice(
  rail: ClaimSponsorContext,
  {
    over = {},
    minter = FACTORY,
  }: { over?: Partial<PendingRegistrationRecord>; minter?: Address } = {},
) {
  const registration = pendingRecord({
    terms: ticketBoundTerms({ proverTip: TIP.toString() }),
    ...over,
  })
  const wallet = { networkId: "0xnet", node: releaseNode({}), pxe: {} }
  const stores = openTestSession({ wallet })
  assignReads(stores.page.chain, {
    oxideTuple: async () => TUPLE,
    multiStepExecutor: async () => EXECUTOR,
    portalDomain: async () => portalDomain(PORTAL),
    ...l1Reads(releaseL1(SIPA as Address)),
  })
  await seedRegistration(registration)
  await seedRegistrationRail(registration, {
    phase: "broadcast",
    origin: {
      protocol: "factory",
      sipaFactory: minter,
      implementation: `0x${"1c".repeat(20)}`,
      intentHash: `0x${"02".repeat(32)}`,
      resweepable: false,
      recoveryAccount: registration.account as Address,
      recoveryCommitment: `0x${"03".repeat(32)}`,
      accountFactory: `0x${"af".repeat(20)}`,
      forwardingTable: `0x${"fb".repeat(20)}`,
    },
  })
  const page = Object.create(stores.page, {
    speedupEstimator: { value: fixed("speedupEstimator", { estimate: async () => FASTER }) },
  })
  return registrationSlice(
    {
      wallet,
      account: { getAddress: () => ({ toString: () => registration.l2Address }) },
      session: Object.create(stores, { page: { value: page } }),
    } as never,
    NOTE,
    rail,
  )
}

describe("a golden ticket's funding burn", () => {
  afterEach(() => closeTestSession())

  it("burns the address's target and the withdrawal fee, with no tip, on a rail that takes no latency tip", async () => {
    const burn = await slice(VOUCHER)
    expect(burn).toMatchObject({
      amount: SIPA_TARGET + FEE,
      target: SIPA_TARGET,
      returned: dai(0.01),
      withdrawalFee: FEE,
      proverTip: 0n,
      withdrawal: { executorPayout: { fee: FEE }, release: { latency: undefined } },
    })
    expect(burn?.l1Recipient.toString().toLowerCase()).toBe(SIPA.toLowerCase())
  })

  it("burns the committed tip to the fee jar, and tips its release's prover, on a rail that takes one", async () => {
    const burn = await slice(TIPPED_VOUCHER)
    expect(burn).toMatchObject({
      amount: SIPA_TARGET + FEE + TIP,
      target: SIPA_TARGET,
      withdrawalFee: FEE,
      proverTip: TIP,
      withdrawal: { executorPayout: { fee: FEE + TIP } },
    })
    expect(burn?.withdrawal.release.latency?.tip).toBeGreaterThan(0n)
  })

  it.each([
    ["its release", { ...VOUCHER, allowance: 1n }],
    ["the latency tip of the tip it committed", { ...TIPPED_VOUCHER, maxLatencyTip: 1n }],
  ])("refuses a burn whose voucher cannot pay %s", async (_what, rail) => {
    await expect(slice(rail)).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
  })

  it.each([
    ["is retired", { over: { retiredAt: 5 } }],
    ["another deployment's factory minted", { minter: `0x${"0f".repeat(20)}` as Address }],
  ])("refuses a burn to a published address that %s", async (_what, address) => {
    await expect(slice(VOUCHER, address)).rejects.toMatchObject({ code: "deposit.addressRetired" })
  })
})
