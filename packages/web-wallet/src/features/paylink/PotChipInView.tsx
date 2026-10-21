import { useState } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { dollars, parseEscrowAmount, useBalance } from "@obsidion/front-core"
import type { PaylinkParams } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { runUserFlow } from "../provingGate"
import { SavingsQuoteChangedError } from "../savings/quoteChanged"
import { HeroAmountInput } from "./NewPotForm"
import { PotCardView } from "./PotCardView"
import { POT_MOVE_ETA } from "./potProposals"
import { usePotCard } from "./potCard"
import { addToSavingPot } from "./potSavingsSync"
import type { SplitLinkDeps } from "./splitLink"

/**
 * A pot open to its link, for someone outside the roster: its public numbers and owners, and a chip-in
 * from their zk.money balance. Without a wallet, the button signs them in or up first.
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
  const card = usePotCard(params)
  const { walletBalance } = useBalance()
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const [amount, setAmount] = useState("")
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()

  let atomic: bigint | undefined
  try {
    atomic = amount.trim() ? parseEscrowAmount(amount, decimals).atomic : undefined
  } catch {
    atomic = undefined
  }

  const pay = async () => {
    if (!deps || !atomic || busy) return
    setBusy(true)
    setNote(undefined)
    try {
      await runUserFlow(() => addToSavingPot(deps, fragment, atomic!))
      setAmount("")
      setNote(`Added. It shows here once it reaches the pot. ${POT_MOVE_ETA}.`)
    } catch (e) {
      if (e instanceof SavingsQuoteChangedError) setNote(e.message)
      else showReportableError(e, "paylink:split-chip-in")
    } finally {
      setBusy(false)
    }
  }

  return (
    <PotCardView params={params} numbers={card.numbers} error={card.error}>
      <div className="ww-pay__form" style={{ marginTop: 16, gap: 12 }}>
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
          title={busy ? "Adding…" : "Pay with zk.money"}
          isLoading={busy}
          isDisabled={!!deps && (!atomic || atomic <= 0n)}
          onClick={() => (deps ? void pay() : onSignIn())}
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
