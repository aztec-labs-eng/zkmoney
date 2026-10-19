/**
 * The speed-up a withdrawal still waiting on its epoch's proof can buy.
 *
 * The tip on the sent burn cannot be raised, so this sends a second burn carrying nothing but a
 * prover tip. A partial proof covers its epoch's prefix from the first checkpoint, so that burn
 * pulls the waiting one in with it. Nothing renders unless a tip would actually buy time: see
 * {@link useSpeedUpOffer}, which withdraws the offer once the epoch can no longer be tipped.
 */
import { useState } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { usdFigure } from "../../ui/format"
import { useScreenedAddress } from "../../ui/screening"
import { useSpeedUpOffer } from "./speedUpPending"
import { submitSpeedUpBurn } from "./withdrawGateway"

/** The phases that are waiting for the proof, as the tracker reads them. */
const AWAITING_PROOF = ["l2_mined", "awaiting_proven"]

export function SpeedUpWithdrawal({ record }: { record: WithdrawalRecord }) {
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  // The burn re-screens its recipient, as every sponsored burn does.
  const { screener } = useScreenedAddress(record.recipient, "withdraw")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const waiting = AWAITING_PROOF.includes(record.phase)
  const { offer } = useSpeedUpOffer({
    active: waiting && !sending,
    node: obsidionWallet?.node,
    record,
  })

  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService)
  if (!waiting || !offer || !ready) return null

  const tip = usdFigure(formatUnits(offer.proverTip, DEFAULT_DECIMALS))
  const start = async () => {
    setSending(true)
    setError(undefined)
    try {
      await submitSpeedUpBurn(
        {
          wallet: obsidionWallet,
          account: obsidionAccount,
          tokenService,
          contractService,
          screener,
        },
        record,
        offer.proverTip,
        () => {},
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not speed it up")
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <PrimaryGradientButton
        title={sending ? "Speeding up…" : `Speed it up for ${tip}`}
        disabled={sending}
        onClick={() => void start()}
      />
      {error && <p role="alert">{error}</p>}
    </>
  )
}
