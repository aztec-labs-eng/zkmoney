import { useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { normalizeTag, useAccountContext, useAztecContext } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { usdFigure } from "../../ui/format"
import { chooseOwnName } from "./chooseOwnName"
import { useNameAvailability } from "./nameAvailability"
import { TagAvailabilityNotes } from "./steps/TagAvailabilityNotes"

const PAY_PRICE = usdFigure(
  formatUnits(
    REGISTRATION_ASK_DEPOSIT_TOTAL.standard - REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
    18,
  ),
)

/** Picks a name of the user's own before the first deposit, in place of the drawn `tag`. */
export function ChooseNameSheet({ tag, onClose }: { tag: string; onClose: () => void }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const name = normalizeTag(typed)
  const fresh = name !== null && name !== tag
  const { status, checking } = useNameAvailability(typed, fresh)
  const available = fresh && !checking && status === "available"

  const pay = async () => {
    if (!available || !name || !obsidionAccount || !obsidionWallet) return
    setBusy(true)
    setError(undefined)
    try {
      await chooseOwnName(name, obsidionAccount, obsidionWallet)
      onClose()
      if (pathname !== "/deposit") navigate("/deposit")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <Modal
      variant="bare"
      className="ww-deposit-warning ww-deposit-sheet ww-choose-name"
      label="Choose your name"
      onClose={busy ? undefined : onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={busy ? undefined : onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Choose your name
      </GradientText>
      <span className="ww-invite-field__input ww-choose-name__field">
        <span>@</span>
        <input
          aria-label="Your name"
          placeholder="name"
          value={typed}
          autoFocus
          disabled={busy}
          onChange={(e) => setTyped(e.target.value.replace(/^@/, "").toLowerCase())}
        />
      </span>
      {available ? (
        <p className="ww-choose-name__ok">@{name} is available</p>
      ) : (
        <TagAvailabilityNotes
          typed={typed}
          valid={name !== null}
          availability={status}
          checking={checking}
          resuming={false}
        />
      )}
      <p className="ww-choose-name__label">How to get it</p>
      <div className="ww-choose-name__route" role="radio" aria-checked="true">
        <span className="ww-choose-name__dot" />
        <span>Pay</span>
        <b>{PAY_PRICE}</b>
      </div>
      {error && (
        <p className="ww-invite__error" role="alert">
          {error}
        </p>
      )}
      <PrimaryGradientButton
        title={`Add ${PAY_PRICE} to my deposit`}
        isDisabled={!available}
        isLoading={busy}
        onClick={() => void pay()}
      />
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        disabled={busy}
        onClick={onClose}
      >
        Keep @{tag}
      </button>
    </Modal>
  )
}
