/**
 * A private donation to a pot open to its link: two sponsored transactions from one tap and one passkey
 * prompt. The first moves the donor's DAI to a one-time relay only this wallet holds the keys of; the
 * second, once the first is in a block, has the relay pay the pot. The pot's `Transfer` names the
 * relay, never the donor. The plan is kept until the second lands, so a reload between them finishes
 * it instead of leaving the DAI at the relay.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { donationRelaySecret, nextOperationId, PaylinkService } from "@obsidion/sdk"
import { money, potDonationId, sanitizePotName } from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { walletStorage } from "../../platform/storage/walletStorage"
import { claimSponsorContext, noteSubscribed } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { runOperation } from "../operations/operations"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { paylinkEscrowAddress } from "./potRoster"
import { potSaves } from "./potSavingsSync"
import { decodeSplitFragment, potActivityStore, type SplitLinkDeps } from "./splitLink"

/** A donation between its two transactions. */
export interface DonationPlan {
  pot: string
  fragment: string
  /** This wallet's donation counter for the pot: the relay secret's last input. */
  k: number
  /** DAI base units. */
  amount: string
  /** Transaction 1's hash, once it landed. */
  funded?: string
}

const PLANS_KEY = "webwallet.pot.donationPlans"
/** `funded` for a first transaction found by the relay's balance, whose hash was never kept. */
const LANDED = "landed"
const counterKey = (pot: string) => `webwallet.pot.donationCounter.${pot.toLowerCase()}`

export function pendingDonations(pot?: string): DonationPlan[] {
  try {
    const plans = JSON.parse(walletStorage.getItem(PLANS_KEY) ?? "[]") as DonationPlan[]
    return pot ? plans.filter((p) => p.pot.toLowerCase() === pot.toLowerCase()) : plans
  } catch {
    return []
  }
}

function savePlans(plans: DonationPlan[]): void {
  walletStorage.setItem(PLANS_KEY, JSON.stringify(plans))
}

function putPlan(plan: DonationPlan): void {
  savePlans([...pendingDonations().filter((p) => !samePlan(p, plan)), plan])
}

function dropPlan(plan: DonationPlan): void {
  savePlans(pendingDonations().filter((p) => !samePlan(p, plan)))
}

const samePlan = (a: DonationPlan, b: DonationPlan) =>
  a.pot.toLowerCase() === b.pot.toLowerCase() && a.k === b.k

/** Takes the next counter for `pot`, so no two donations share a relay. */
export function nextDonationCounter(pot: string): number {
  const k = Number(walletStorage.getItem(counterKey(pot)) ?? 0)
  walletStorage.setItem(counterKey(pot), String(k + 1))
  return k
}

/** Plans a donation: a fresh counter and the plan kept before anything is signed. */
export async function planDonation(fragment: string, amount: bigint): Promise<DonationPlan> {
  const params = decodeSplitFragment(fragment)
  if (!params.potOpen) throw new Error("This pot doesn't take donations from its link.")
  if (potSaves(params)) throw new Error("This pot takes donations through savings.")
  if (amount <= 0n) throw new Error("Enter an amount")
  const pot = (await paylinkEscrowAddress(fragment, params)).toString()
  const plan = { pot, fragment, k: nextDonationCounter(pot), amount: amount.toString() }
  putPlan(plan)
  return plan
}

function service(deps: SplitLinkDeps): PaylinkService {
  return new PaylinkService(
    deps.wallet,
    deps.account,
    deps.tokenService,
    deps.contractService,
    undefined,
    deps.teeSigner,
  )
}

async function relaySecret(plan: DonationPlan) {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet is locked. Unlock to finish this donation")
  return donationRelaySecret(msk, AztecAddress.fromStringUnsafe(plan.pot), plan.k)
}

/** Each sponsored transaction reads its own sponsor: the first may subscribe, the second must not. */
async function sponsorFor(deps: SplitLinkDeps) {
  const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
  return {
    sponsor,
    mined: () => {
      if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress, sponsor.railId)
      maybeRefuelFpc(deps)
    },
  }
}

export interface DonationSteps {
  /** What the plan's relay holds: a first transaction that landed unrecorded shows here. */
  held: (plan: DonationPlan) => Promise<bigint>
  fund: (plan: DonationPlan, operationId: string) => Promise<string>
  release: (plan: DonationPlan, operationId: string) => Promise<string>
}

/** The two transactions, on the sponsored rail. */
export function donationSteps(deps: SplitLinkDeps): DonationSteps {
  const svc = service(deps)
  return {
    held: async (plan) => svc.donationRelayBalance(await relaySecret(plan)),
    fund: async (plan, operationId) => {
      const { sponsor, mined } = await sponsorFor(deps)
      const { relay, txHash } = await svc.fundDonationRelay(
        await relaySecret(plan),
        BigInt(plan.amount),
        sponsor,
        { operationId },
      )
      mined()
      const params = decodeSplitFragment(plan.fragment)
      await potActivityStore()
        .add({
          kind: "donation",
          id: potDonationId(relay.toString()),
          at: Date.now(),
          relay: relay.toString(),
          potAddress: plan.pot,
          fragment: plan.fragment,
          ...(sanitizePotName(params.name) && { potName: sanitizePotName(params.name) }),
        })
        .catch(() => undefined)
      return txHash
    },
    release: async (plan, operationId) => {
      const { sponsor, mined } = await sponsorFor(deps)
      const txHash = await svc.releaseDonation(
        await relaySecret(plan),
        AztecAddress.fromStringUnsafe(plan.pot),
        BigInt(plan.amount),
        sponsor,
        { operationId },
      )
      mined()
      return txHash
    },
  }
}

/**
 * Runs a planned donation from where it stands, as one operation the bell reports: transaction 1
 * unless it already landed, then transaction 2. Resolves with both hashes once the pot is paid.
 */
export function runDonation(
  plan: DonationPlan,
  steps: DonationSteps,
): Promise<{ funded: string; released: string }> {
  const params = decodeSplitFragment(plan.fragment)
  const amount = money(BigInt(plan.amount), tokenDecimalsForNetwork(getConfig().network))
  const summary = `${amount} to ${sanitizePotName(params.name) ?? "a pot"}`
  return runOperation(
    { operationId: nextOperationId("send"), flow: "send", summary },
    async (op) => {
      let current = plan
      if (!current.funded) {
        // Never fund twice: a first transaction that landed before its hash was kept already paid the relay.
        const landed = (await steps.held(current)) >= BigInt(current.amount)
        current = {
          ...current,
          funded: landed ? LANDED : await steps.fund(current, op.operationId),
        }
        putPlan(current)
      }
      const released = await steps.release(current, op.operationId)
      dropPlan(current)
      return { funded: current.funded!, released }
    },
  )
}

/** Gives up on a plan whose first transaction never landed, so it is not offered again. */
export function abandonDonation(plan: DonationPlan): void {
  if (!plan.funded) dropPlan(plan)
}
