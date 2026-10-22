import { useCallback, useEffect, useMemo, useState } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  dollars,
  money,
  parseEscrowAmount,
  sanitizePotName,
  useBalance,
} from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { useActionVerdict } from "../actionGate"
import { RegistrationPendingError } from "../onboarding/registrationRail"
import { Modal } from "../../ui/Modal"
import { runUserFlow } from "../provingGate"
import { SavingsQuoteChangedError } from "../savings/quoteChanged"
import { HeroAmountInput } from "./NewPotForm"
import { PotCardView } from "./PotCardView"
import { usePotCard } from "./potCard"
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
import { decodeSplitFragment, type SplitLinkDeps } from "./splitLink"
import { usePaylinkDeps } from "./usePaylinkDeps"

const REGISTERING_NOTE = "Your name is still reaching the network. You can chip in once it lands."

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
  // Read as the card reads it, so the page and an X card always agree.
  const { numbers, error } = usePotCard(params, deps?.wallet.node)
  const { walletBalance } = useBalance()
  // Held like Send: a donation rides the sponsored rail, which waits on the account's registration.
  const verdict = useActionVerdict("send")
  const held = !!deps && verdict !== "open"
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
      else if (e instanceof RegistrationPendingError) setNote(REGISTERING_NOTE)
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
    <PotCardView params={params} numbers={numbers} error={error}>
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
          isDisabled={!!deps && (held || !atomic || atomic <= 0n)}
          onClick={() => (deps ? pay() : onSignIn())}
        />
        {(note || held) && (
          <span className="ww-pot-hint" style={{ textAlign: "center" }}>
            {note ?? (verdict === "registering" ? REGISTERING_NOTE : "Checking your account…")}
          </span>
        )}
      </div>
    </PotCardView>
  )
}

/** A pot link a signed-in non-member opened, as a sheet over Home. */
export function PotChipInModal({ fragment, onClose }: { fragment: string; onClose: () => void }) {
  const deps = usePaylinkDeps()
  const params = useMemo(() => {
    try {
      return decodeSplitFragment(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  useEffect(() => {
    if (!params) onClose()
  }, [params, onClose])
  if (!params) return null
  return (
    <Modal title={sanitizePotName(params.name) ?? "Pot"} onClose={onClose}>
      <PotChipInView params={params} fragment={fragment} deps={deps} onSignIn={onClose} />
    </Modal>
  )
}
