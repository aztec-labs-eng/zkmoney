/**
 * The speed-up a withdrawal still waiting on its epoch's proof can buy.
 *
 * The tip on the sent burn cannot be raised, so this sends a second burn carrying nothing but a
 * prover tip. A partial proof covers its epoch's prefix from the first checkpoint, so that burn
 * pulls the waiting one in with it. Nothing renders unless a tip would actually buy time: see
 * {@link useSpeedUpOffer}, which withdraws the offer once the epoch can no longer be tipped.
 */
import { useCallback, useEffect, useState } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  useAssetContext,
  useAztecContext,
  useOptionalAccountContext,
  useOptionalContractServiceContext,
  useOptionalScreener,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { usdFigure } from "../../ui/format"
import { useSpeedUpOffer } from "./speedUpPending"
import { getWithdrawalStore, submitSpeedUpBurn } from "./withdrawGateway"

/** The phases that are waiting for the proof, as the tracker reads them. */
const AWAITING_PROOF = ["l2_mined", "awaiting_proven"]

export function SpeedUpWithdrawal({ record }: { record: WithdrawalRecord }) {
  // Only the id is taken from the prop. One caller hands over the row it held when its sheet
  // opened, and a withdrawal that proves while that sheet sits open would otherwise still look
  // like it were waiting, and sell a tip that buys nothing.
  const localId = record.localId
  const [live, setLive] = useState<WithdrawalRecord | null>(() => getWithdrawalStore().get(localId))
  useEffect(() => {
    const store = getWithdrawalStore()
    setLive(store.get(localId))
    return store.onListChanged(() => setLive(store.get(localId)))
  }, [localId])

  const { obsidionWallet } = useAztecContext()
  const { tokenService } = useAssetContext()
  // Optional: this renders inside the activity sheet, which is also mounted in places that carry
  // no account or contract provider. Without them there is nothing to send, so it falls silent.
  const obsidionAccount = useOptionalAccountContext()?.obsidionAccount
  const contractService = useOptionalContractServiceContext()?.contractService
  // Taken straight from the provider rather than through `useScreenedAddress`: the burn re-screens
  // its own recipient, so a second reactive screen on every sheet open would buy nothing.
  const screener = useOptionalScreener()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const waiting = live != null && AWAITING_PROOF.includes(live.phase)
  // The feed hides speed-up burns, so their tips are only visible in the store itself.
  const siblings = useCallback(() => getWithdrawalStore().list(), [])
  const { offer } = useSpeedUpOffer({
    active: waiting && !sending,
    node: obsidionWallet?.node,
    record: live ?? record,
    siblings,
  })

  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService && screener)
  if (!waiting || !offer || !ready) return null

  const tip = usdFigure(formatUnits(offer.proverTip, DEFAULT_DECIMALS))
  const start = async () => {
    // Re-read at the click too: the quote refreshes on a timer, and the proof can land between.
    const current = getWithdrawalStore().get(localId)
    if (!current || !AWAITING_PROOF.includes(current.phase)) {
      setError("This withdrawal is already through.")
      return
    }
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
        current,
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
        isDisabled={sending}
        isLoading={sending}
        onClick={() => void start()}
      />
      {error && <p role="alert">{error}</p>}
    </>
  )
}
