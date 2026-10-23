/**
 * Which FPCs a fund run tops up, and to what. Pure: the chain reads, the bridge and the claims
 * live in fund.ts.
 *
 * Without explicit recipients the run keeps the slot's own FPCs at the floats the deploy would
 * bridge. An explicit recipient is any FPC address the operator names — a retired ClaimFPC
 * generation, or one from another slot — sized by the run's overrides or the default float.
 */
import { Network } from "@obsidion/core/constants"
import { claimFpcFloat, DEFAULT_FPC_FLOAT, type FpcFloat } from "./deployEnv.js"

/** The slot's FPC addresses. ClaimFPC is unknown without the oxide manifest; PasswordFPC without a password. */
export interface SlotFpcs {
  sponsorFpc: string
  claimFpc?: string
  passwordFpc?: string
}

export interface FundTarget extends FpcFloat {
  alias: string
  address: string
}

export interface FundPlan {
  /** The PasswordFPC, topped up through its own `refuel`; absent when the slot pays through sponsorship. */
  refuel?: FundTarget
  /** Everything else, bridged and claimed by the admin through the deploy framework's fund steps. */
  fund: FundTarget[]
}

export interface FundPlanInput {
  network: Network
  slot: SlotFpcs
  recipients?: string[]
  /** Override the bridged amount (wei) for every target this run. */
  amount?: bigint
  /** Override the balance (wei) under which a target is topped up. */
  threshold?: bigint
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/

function same(a: string | undefined, b: string): boolean {
  return a !== undefined && a.toLowerCase() === b.toLowerCase()
}

export function planFundRun(input: FundPlanInput): FundPlan {
  const { network, slot } = input
  if (input.amount !== undefined && input.amount <= 0n) {
    throw new Error(`a fund amount must be positive, got ${input.amount}`)
  }
  if (input.threshold !== undefined && input.threshold < 0n) {
    throw new Error(`a fund threshold cannot be negative, got ${input.threshold}`)
  }
  const sized = (base: FpcFloat): FpcFloat => ({
    threshold: input.threshold ?? base.threshold,
    amount: input.amount ?? base.amount,
  })

  if (input.recipients && input.recipients.length > 0) {
    const plan: FundPlan = { fund: [] }
    const seen = new Set<string>()
    for (const recipient of input.recipients) {
      if (!HEX32.test(recipient)) {
        throw new Error(`recipient ${recipient} is not a 32-byte Aztec address`)
      }
      const key = recipient.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)

      if (same(slot.passwordFpc, recipient)) {
        plan.refuel = { alias: "passwordFPC", address: recipient, ...sized(DEFAULT_FPC_FLOAT) }
      } else if (same(slot.sponsorFpc, recipient)) {
        if (network === Network.MAINNET) {
          throw new Error(
            `${recipient} is this slot's sponsorFPC — an ungated FPC that mainnet deliberately leaves unfunded`,
          )
        }
        plan.fund.push({ alias: "sponsorFPC", address: recipient, ...sized(DEFAULT_FPC_FLOAT) })
      } else if (same(slot.claimFpc, recipient)) {
        plan.fund.push({ alias: "claimFpc", address: recipient, ...sized(claimFpcFloat(network)) })
      } else {
        plan.fund.push({ alias: recipient, address: recipient, ...sized(DEFAULT_FPC_FLOAT) })
      }
    }
    return plan
  }

  if (!slot.claimFpc) {
    throw new Error(
      "the slot's ClaimFPC address is unknown — set OXIDE_MANIFEST_URL and OXIDE_PORTAL, or name " +
        "the FPCs to fund with --recipient",
    )
  }
  const plan: FundPlan = {
    fund: [{ alias: "claimFpc", address: slot.claimFpc, ...sized(claimFpcFloat(network)) }],
  }
  if (slot.passwordFpc) {
    plan.refuel = { alias: "passwordFPC", address: slot.passwordFpc, ...sized(DEFAULT_FPC_FLOAT) }
  }
  // Mainnet deliberately runs the drainable sponsorFPC dry: nothing pays through it there.
  if (network !== Network.MAINNET) {
    plan.fund.push({ alias: "sponsorFPC", address: slot.sponsorFpc, ...sized(DEFAULT_FPC_FLOAT) })
  }
  return plan
}
