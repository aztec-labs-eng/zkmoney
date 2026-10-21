import { useCallback, useEffect, useState } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { dollars, money, parseEscrowAmount, useBalance } from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { runUserFlow } from "../provingGate"
import { SavingsQuoteChangedError } from "../savings/quoteChanged"
import { HeroAmountInput } from "./NewPotForm"
import { PotCardView } from "./PotCardView"
import { usePotCard, type PotCardNumbers } from "./potCard"
import {
  donationSteps,
  pendingDonations,
  planDonation,
  runDonation,
  type DonationPlan,
} from "./potDonation"
import { POT_MOVE_ETA } from "./potProposals"
import { paylinkEscrowAddress } from "./potRoster"
import { addToSavingPot, potSaves } from "./potSavingsSync"
import { splitLinkStatus, type SplitLinkDeps } from "./splitLink"

/**
 * A pot open to its link, for someone outside the roster: its numbers and owners, and a donation from
 * their zk.money balance. A DAI pot takes it through a one-time relay, so the pot never sees who
 * gave; a pot that saves takes it as a Sky move. Without a wallet, the button signs them in or up.
 */
export function PotChipInView({
  params,
  fragment,
  deps,
  onSignIn,
}: {
  params: PaylinkParams
  fragment: string
  deps?: SplitLinkDeps
  onSignIn: () => void
}) {
  const saves = potSaves(params)
  const card = usePotCard(saves ? params : undefined)
  const held = useDaiHeld(saves ? undefined : deps, fragment)
  const numbers: PotCardNumbers | undefined = saves
    ? card.numbers
    : held === undefined
    ? undefined
    : { raised: held, contributions: undefined }
  const { walletBalance } = useBalance()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const [amount, setAmount] = useState("")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()
  const [halfway, setHalfway] = useState<DonationPlan[]>([])
  const reloadHalfway = useCallback(async () => {
    if (saves) return
    const pot = (await paylinkEscrowAddress(fragment, params)).toString()
    setHalfway(pendingDonations(pot))
  }, [saves, fragment, params])
  useEffect(() => void reloadHalfway().catch(() => undefined), [reloadHalfway])

  let atomic: bigint | undefined
  try {
    atomic = amount.trim() ? parseEscrowAmount(amount, decimals).atomic : undefined
  } catch {
    atomic = undefined
  }

  const run = async (go: () => Promise<void>, done: string) => {
    if (busy) return
    setBusy(true)
    setNote(undefined)
    try {
      await go()
      setNote(done)
    } catch (e) {
      if (e instanceof SavingsQuoteChangedError) setNote(e.message)
      else showReportableError(e, "paylink:split-chip-in")
    } finally {
      setBusy(false)
      void reloadHalfway().catch(() => undefined)
    }
  }

  const pay = () => {
    if (!deps || !atomic) return
    if (saves) {
      void run(async () => {
        await runUserFlow(() => addToSavingPot(deps, fragment, atomic!))
        setAmount("")
      }, `Added. It shows here once it reaches the pot. ${POT_MOVE_ETA}.`)
      return
    }
    void run(async () => {
      const plan = await planDonation(fragment, atomic!)
      setAmount("")
      await runDonation(plan, donationSteps(deps))
    }, "Donated. The pot can't see who gave it.")
  }

  const finish = (plan: DonationPlan) =>
    deps &&
    void run(
      () => runDonation(plan, donationSteps(deps)).then(() => undefined),
      "Donation finished.",
    )

  return (
    <PotCardView params={params} numbers={numbers} error={card.error}>
      <div className="ww-pay__form" style={{ marginTop: 16, gap: 12 }}>
        {deps &&
          halfway.map((plan) => (
            <PrimaryGradientButton
              key={plan.k}
              title={`Finish your ${money(BigInt(plan.amount), decimals)} donation`}
              buttonStyle="dark"
              isDisabled={busy}
              onClick={() => finish(plan)}
            />
          ))}
        {deps && (
          <div className="ww-pot-hero" style={{ padding: 0 }}>
            <HeroAmountInput
              label="Amount"
              value={amount}
              decimals={decimals}
              onChange={setAmount}
            />
            <span className="ww-pot-hint">
              Available: {dollars(Number(walletBalance) || 0, { cents: true })}
            </span>
          </div>
        )}
        <PrimaryGradientButton
          title={busy ? "Sending…" : "Pay with zk.money"}
          isLoading={busy}
          isDisabled={!!deps && (!atomic || atomic <= 0n)}
          onClick={() => (deps ? pay() : onSignIn())}
        />
        {note && (
          <span className="ww-pot-hint" style={{ textAlign: "center" }}>
            {note}
          </span>
        )}
      </div>
    </PotCardView>
  )
}

/** A DAI pot's balance, read through this wallet's PXE with the link's keys. */
function useDaiHeld(deps: SplitLinkDeps | undefined, fragment: string): bigint | undefined {
  const [held, setHeld] = useState<bigint>()
  useEffect(() => {
    if (!deps) return
    let live = true
    const read = () =>
      splitLinkStatus(deps, fragment)
        .then(({ status }) => live && setHeld(status.held))
        .catch(() => undefined)
    void read()
    const timer = setInterval(read, 10_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [deps, fragment])
  return held
}
