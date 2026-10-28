// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  derivePotSigningPubkey,
  payoutTicketToWire,
  potOutLeg,
  potOutRecoverySalt,
  potOutSalt,
  skyEscrowArgsToWire,
  type PotOutDestination,
  type PotOutLeg,
} from "@obsidion/sdk"
import { SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import type { Address, Hex } from "viem"
import {
  POT_OTHER_VERSION,
  POT_OUT_STALE,
  buildPotMemberOut,
  buildPotOutsiderOut,
  buildPotPayoutTicket,
  checkPotOut,
  potPaidClaim,
  potVersionProblem,
  type PotOutCheckContext,
} from "../../../src/core/services/pots"
import type { RegistryTagResolution } from "../../../src/core/services/RegistryTagResolver"

let addressSeed = 0x1000n
const nextAddress = () => AztecAddress.fromBigIntUnsafe(addressSeed++)
const eth = (v: bigint) => EthAddress.fromString(`0x${v.toString(16).padStart(40, "0")}`)
const FACTORY = "0x00000000000000000000000000000000000fac70" as Address
const EXECUTOR = eth(0x5e1n)
const DAI = eth(0xda1n)
const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }
const NOW = 1_900_000_000n
const QUOTE = {
  escrowTip: 10n ** 18n,
  releaseTip: 2n * 10n ** 18n,
  withdrawalCutShares: 0n,
  depositCut: 0n,
  sharePrice: 125n * 10n ** 16n,
}

const strip = (d: PotOutDestination) => {
  const { recipientCommitment: _, ...escrowArgs } = skyEscrowArgsToWire(d.escrowArgs)
  return escrowArgs
}

async function memberCase() {
  const master = Fr.random()
  const potAddress = nextAddress()
  const ticket = await buildPotPayoutTicket({
    masterSecret: master,
    member: nextAddress(),
    recoveryAccount: eth(0xbeefn),
    potAddress,
    ...CHAIN,
    slot: 1,
    k: 0,
    factory: FACTORY,
    l1Executor: EXECUTOR,
    dai: DAI,
    quote: QUOTE,
    now: NOW,
  })
  const leg = potOutLeg(ticket.destination, {
    l1Executor: EXECUTOR,
    amount: ticket.minOut + 5n,
    dai: DAI,
  })
  const out: PotOutLeg = {
    ...leg,
    build: {
      kind: "member",
      factory: FACTORY.toLowerCase(),
      escrowArgs: strip(ticket.destination),
      releaseTip: ticket.destination.releaseTip.toString(),
      fpcCut: "0",
      member: { memberIndex: 1, ticket: payoutTicketToWire(ticket) },
    },
  }
  const ctx: PotOutCheckContext = {
    potAddress,
    linkSecret: Fr.random(),
    ...CHAIN,
    signerPubkeys: [
      await derivePotSigningPubkey(Fr.random()),
      await derivePotSigningPubkey(master),
    ],
    factory: FACTORY,
    l1Executor: EXECUTOR,
    dai: DAI,
    quote: QUOTE,
    resolveTag: async () => ({ status: "notFound" }),
    now: NOW,
  }
  return { out, ctx, ticket }
}

async function outsiderCase() {
  const linkSecret = Fr.random()
  const recipient = nextAddress()
  const account = eth(0xca401n)
  const nonce = Fr.random().toString() as Hex
  const destination: PotOutDestination = {
    factory: FACTORY,
    escrowArgs: {
      route: SkyRoute.Unstake,
      recipientCommitment: (
        await computeRecipientCommitment(potOutSalt(linkSecret, nonce), recipient)
      ).toString() as Hex,
      recoveryCommitment: deriveRecoveryCommitment(
        potOutRecoverySalt(linkSecret, nonce),
        account,
      ).toString() as Hex,
      relayerTip: QUOTE.escrowTip,
      nonce,
    },
    releaseTip: QUOTE.releaseTip,
  }
  const out: PotOutLeg = {
    ...potOutLeg(destination, { l1Executor: EXECUTOR, amount: 10n ** 18n, dai: DAI }),
    build: {
      kind: "outsider",
      factory: FACTORY.toLowerCase(),
      escrowArgs: strip(destination),
      releaseTip: destination.releaseTip.toString(),
      fpcCut: "0",
      outsider: { recipient: recipient.toString(), recipientTag: "carol" },
    },
  }
  const resolved: RegistryTagResolution = {
    status: "resolved",
    account: account.toString(),
    l2Address: recipient.toString(),
    rollupId: "1",
    sipaStealthPublicKey: { x: 1n, y: 2n },
    xmtpAddress: eth(9n).toString(),
  }
  const ctx: PotOutCheckContext = {
    potAddress: nextAddress(),
    linkSecret,
    ...CHAIN,
    signerPubkeys: [],
    factory: FACTORY,
    l1Executor: EXECUTOR,
    dai: DAI,
    quote: QUOTE,
    resolveTag: async () => resolved,
    now: NOW,
  }
  return { out, ctx, resolved }
}

describe("checkPotOut", () => {
  it("passes a member payout on their own ticket and an outsider payout with a Registry account", async () => {
    const member = await memberCase()
    expect(await checkPotOut(member.out, member.ctx)).toBeNull()
    const outsider = await outsiderCase()
    expect(await checkPotOut(outsider.out, outsider.ctx)).toBeNull()
  })

  it("refuses another factory, executor or route", async () => {
    const { out, ctx } = await memberCase()
    expect(await checkPotOut(out, { ...ctx, factory: ("0x" + "1".repeat(40)) as Address })).toMatch(
      /factory/,
    )
    expect(await checkPotOut(out, { ...ctx, l1Executor: eth(7n) })).toMatch(/executor/)
    const stake = {
      ...out,
      build: { ...out.build!, escrowArgs: { ...out.build!.escrowArgs, route: 0 as const } },
    }
    expect(await checkPotOut(stake, ctx)).toMatch(/unstake/)
  })

  it("refuses an expired or forged ticket, and a payout under its minimum", async () => {
    const { out, ctx, ticket } = await memberCase()
    expect(await checkPotOut(out, { ...ctx, now: ticket.validUntil })).toBe(POT_OUT_STALE)
    const forged = { ...ctx, signerPubkeys: [ctx.signerPubkeys[0]!, ctx.signerPubkeys[0]!] }
    expect(await checkPotOut(out, forged)).toMatch(/signature/)
    expect(await checkPotOut({ ...out, amount: ticket.minOut - 1n }, ctx)).toMatch(/minimum/)
  })

  it("refuses a payout that departs from the ticket's escrow or payload", async () => {
    const { out, ctx } = await memberCase()
    expect(await checkPotOut({ ...out, userPayloadHash: Fr.random() }, ctx)).toMatch(/ticket/)
    const bumped = {
      ...out,
      build: { ...out.build!, escrowArgs: { ...out.build!.escrowArgs, relayerTip: "1" } },
    }
    expect(await checkPotOut(bumped, ctx)).toMatch(/ticket/)
  })

  it("refuses an outsider payout to another recipient, recovery, or a name with no account", async () => {
    const { out, ctx, resolved } = await outsiderCase()
    const other = nextAddress().toString()
    const moved = {
      ...out,
      build: { ...out.build!, outsider: { recipient: other, recipientTag: "carol" } },
    }
    expect(
      await checkPotOut(moved, {
        ...ctx,
        resolveTag: async () => ({ ...resolved, l2Address: other }),
      }),
    ).toMatch(/another escrow/)
    expect(
      await checkPotOut(out, {
        ...ctx,
        resolveTag: async () => ({ ...resolved, account: eth(0xbadn).toString() }),
      }),
    ).toMatch(/recovers/)
    expect(
      await checkPotOut(out, { ...ctx, resolveTag: async () => ({ status: "notFound" }) }),
    ).toMatch(/no account/)
    expect(
      await checkPotOut(out, {
        ...ctx,
        resolveTag: async () => ({ ...resolved, l2Address: other }),
      }),
    ).toMatch(/not that name/)
  })

  it("refuses an amount over the share cap", async () => {
    const { out, ctx } = await outsiderCase()
    expect(await checkPotOut({ ...out, amount: 10n ** 30n }, ctx)).toMatch(/share cap/)
  })
})

describe("checkPotOut against fees that moved", () => {
  const scaled = (num: bigint, den: bigint) => ({
    ...QUOTE,
    escrowTip: (QUOTE.escrowTip * num) / den,
    releaseTip: (QUOTE.releaseTip * num) / den,
  })
  async function proposedAt(quote: typeof QUOTE) {
    const { ctx, resolved } = await outsiderCase()
    const out = await buildPotOutsiderOut({
      linkSecret: ctx.linkSecret,
      recipient: AztecAddress.fromStringUnsafe((resolved as { l2Address: string }).l2Address),
      recipientTag: "carol",
      recipientAccount: EthAddress.fromString((resolved as { account: string }).account),
      factory: FACTORY,
      l1Executor: EXECUTOR,
      dai: DAI,
      quote,
      amount: 10n ** 18n,
      fpcCut: 0n,
    })
    return { out, ctx }
  }

  it("approves an outsider payout quoted at q while the approver's quote is anywhere from q/2 to 2q", async () => {
    const { out, ctx } = await proposedAt(QUOTE)
    for (const [num, den] of [
      [1n, 2n],
      [3n, 4n],
      [1n, 1n],
      [3n, 2n],
      [2n, 1n],
    ] as const) {
      expect(await checkPotOut(out, { ...ctx, quote: scaled(num, den) })).toBeNull()
    }
  })

  it("refuses a tip over twice the approver's quote plus 10%, either tip", async () => {
    const { out, ctx } = await proposedAt(QUOTE)
    const justUnder = { ...QUOTE, escrowTip: QUOTE.escrowTip / 2n - 1n }
    expect(await checkPotOut(out, { ...ctx, quote: justUnder })).toBe(POT_OUT_STALE)
    const release = { ...QUOTE, releaseTip: QUOTE.releaseTip / 2n - 1n }
    expect(await checkPotOut(out, { ...ctx, quote: release })).toBe(POT_OUT_STALE)
  })

  it("refuses an inflated tip", async () => {
    const { out, ctx } = await proposedAt(scaled(5n, 1n))
    expect(await checkPotOut(out, ctx)).toBe(POT_OUT_STALE)
  })

  it("takes a member's own ticket whatever the approver's quote, and still holds it to its minimum", async () => {
    const { out, ctx, ticket } = await memberCase()
    expect(await checkPotOut(out, { ...ctx, quote: scaled(1n, 10n) })).toBeNull()
    expect(await checkPotOut(out, { ...ctx, quote: scaled(10n, 1n) })).toBeNull()
    expect(await checkPotOut({ ...out, amount: ticket.minOut - 1n }, ctx)).toMatch(/minimum/)
  })
})

describe("potVersionProblem", () => {
  const profile = {
    daiToken: "0xdai",
    savings: { token: "0xsusds", portal: eth(0x5a1n).toString() },
  }

  it("takes a pot on this profile's tokens and a token naming its portal", async () => {
    expect(await potVersionProblem({ token: "0xDAI" }, profile, async () => "")).toBeNull()
    expect(
      await potVersionProblem(
        { token: "0xsusds", arrivalPortal: eth(0x5a1n).toString() },
        profile,
        async () => eth(0x5a1n).toString(),
      ),
    ).toBeNull()
  })

  it("refuses an arrival portal that is not the token's portal, or another profile's tokens", async () => {
    const saving = { token: "0xsusds", arrivalPortal: eth(0x5a1n).toString() }
    expect(await potVersionProblem(saving, profile, async () => eth(0x5a2n).toString())).toBe(
      POT_OTHER_VERSION,
    )
    expect(await potVersionProblem({ token: "0xother" }, profile, async () => "")).toBe(
      POT_OTHER_VERSION,
    )
    expect(
      await potVersionProblem(saving, { daiToken: "0xdai" }, async () => saving.arrivalPortal),
    ).toBe(POT_OTHER_VERSION)
  })
})

describe("buildPotMemberOut and buildPotOutsiderOut", () => {
  it("build out legs every signer's check passes", async () => {
    const member = await memberCase()
    const memberOut = buildPotMemberOut({
      ticket: member.ticket,
      memberIndex: 1,
      amount: member.ticket.minOut + 5n,
      dai: DAI,
      fpcCut: 0n,
    })
    expect(await checkPotOut(memberOut, member.ctx)).toBeNull()

    const outsider = await outsiderCase()
    const recipient = AztecAddress.fromStringUnsafe(outsider.out.build!.outsider!.recipient)
    const outsiderOut = await buildPotOutsiderOut({
      linkSecret: outsider.ctx.linkSecret,
      recipient,
      recipientTag: "carol",
      recipientAccount: EthAddress.fromString((outsider.resolved as { account: string }).account),
      factory: FACTORY,
      l1Executor: EXECUTOR,
      dai: DAI,
      quote: QUOTE,
      amount: 10n ** 18n,
      fpcCut: 0n,
    })
    expect(await checkPotOut(outsiderOut, outsider.ctx)).toBeNull()
  })

  it("gives the outsider the salt their deposit is claimed with", async () => {
    const outsider = await outsiderCase()
    const claim = await potPaidClaim(outsider.out, {
      linkSecret: outsider.ctx.linkSecret,
      dai: DAI,
    })
    const nonce = outsider.out.build!.escrowArgs.nonce as Hex
    expect(claim?.salt.equals(potOutSalt(outsider.ctx.linkSecret, nonce))).toBe(true)
    expect(claim?.recoverySalt.equals(potOutRecoverySalt(outsider.ctx.linkSecret, nonce))).toBe(
      true,
    )
    const member = await memberCase()
    expect(await potPaidClaim(member.out, { linkSecret: Fr.random(), dai: DAI })).toBeUndefined()
  })
})
