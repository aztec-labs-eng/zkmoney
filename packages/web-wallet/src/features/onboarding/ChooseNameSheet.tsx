import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { normalizeTag, useAccountContext, useAztecContext } from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { InviteFriendActions, InviteFriendRow } from "../invite/InviteFriendRow"
import { useInvite } from "../invite/useInvite"
import { fireOnboardingEvent } from "../../lib/analytics"
import { usdFigure } from "../../ui/format"
import { chooseOwnName } from "./chooseOwnName"
import { useNameAvailability, type NameAvailability } from "./nameAvailability"
import type { PastUserState } from "./pastUserCheck"
import { PastUserRoute } from "./PastUserRoute"
import { rememberRegistrationRoute, type RegistrationRoute } from "./registrationFunnel"
import { TagAvailabilityNotes } from "./steps/TagAvailabilityNotes"

const { standard, earned_tag } = REGISTRATION_ASK_DEPOSIT_TOTAL
export const PAY_PRICE = usdFigure(formatUnits(standard - earned_tag, 18))
const VERDICTS: Partial<Record<NameAvailability, string>> = {
  "available": "available",
  "reserved": "taken",
  "blocked": "blocked",
  "blocked-reserved": "blocked",
}
const CHOSEN_ROUTES: Record<"invite" | "past-user" | "pay", string> = {
  "invite": "invite",
  "past-user": "past_user",
  "pay": "pay",
}
const REGISTRATION_ROUTES: Record<"invite" | "past-user" | "pay", RegistrationRoute> = {
  "invite": "invite",
  "past-user": "past_user",
  "pay": "paid",
}

/**
 * Picks a name of the user's own before the first deposit, in place of the drawn `tag`. With
 * `onPick` it only picks: signup, before any account exists, hands the name to the passkey.
 */
export function ChooseNameSheet({
  tag,
  closeLabel = `Keep @${tag}`,
  onBack,
  onClose,
  onPick,
}: {
  tag: string
  /** The close link's label: a drawn tag the user has not seen yet must not be named. */
  closeLabel?: string
  /** Back to the step that opened the sheet. */
  onBack?: () => void
  onClose: () => void
  /** `grantToken`: a past-user proof's grant for `name`, so its claim is free. */
  onPick?: (name: string, grantToken?: string) => void
}) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [route, setRoute] = useState<"invite" | "past-user" | "pay">("pay")
  const [pastUser, setPastUser] = useState<PastUserState>({ step: "connect" })
  // The grant a past-user proof earned before any account exists, and the tag it holds.
  const [earned, setEarned] = useState<{ name: string; token: string }>()
  const invite = useInvite(!onPick)
  const name = normalizeTag(typed)
  const fresh = name !== null && name !== tag
  const { status, checking } = useNameAvailability(typed, fresh)
  const available = fresh && !checking && status === "available"
  useEffect(() => {
    fireOnboardingEvent("name_sheet_opened", {
      screen: pathname === "/deposit" ? "deposit" : "settings",
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, [])
  const checked = useRef<string | null>(null)
  useEffect(() => {
    const verdict = VERDICTS[status]
    if (!fresh || checking || !verdict || checked.current === name) return
    checked.current = name
    fireOnboardingEvent("onboarding_handle_checked", { status: verdict })
  }, [name, fresh, checking, status])

  const deposit = () => {
    onClose()
    if (pathname !== "/deposit") navigate("/deposit")
  }

  const claim = async (earned: boolean) => {
    if (!available || !name || !obsidionAccount || !obsidionWallet) return
    setBusy(true)
    setError(undefined)
    try {
      await chooseOwnName(name, obsidionAccount, obsidionWallet, earned)
      fireOnboardingEvent("name_route_chosen", { route: CHOSEN_ROUTES[route] })
      rememberRegistrationRoute(name, REGISTRATION_ROUTES[route])
      // Home leads with the deposit once the name is confirmed; the deposit screen stays put.
      onClose()
      if (pathname !== "/deposit") navigate("/")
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
      {onBack && (
        <div className="ww-deposit-warning__back">
          <TopNavIconButton
            icon="chevron-left"
            ariaLabel="Back"
            onClick={busy ? undefined : onBack}
          />
        </div>
      )}
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={busy ? undefined : onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Choose your name
      </GradientText>
      <div className="ww-choose-name__name">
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
          <p className="ww-choose-name__ok">
            <Icon name="check-circle" size={14} color="var(--accent-green)" />@{name} is available
          </p>
        ) : (
          <TagAvailabilityNotes
            typed={typed}
            valid={name !== null}
            availability={status}
            checking={checking}
            resuming={false}
          />
        )}
      </div>
      <div
        className="ww-choose-name__routes"
        role="radiogroup"
        aria-labelledby="ww-choose-name-label"
      >
        <p id="ww-choose-name-label" className="ww-choose-name__label">
          How to get it
        </p>
        {/* An invite is bound to an account, which signup has yet to make. */}
        {!onPick && (
          <InviteFriendRow
            invite={invite}
            selected={route === "invite"}
            onSelect={() => setRoute("invite")}
          />
        )}
        <PastUserRoute
          selected={route === "past-user"}
          onSelect={() => setRoute("past-user")}
          onChange={setPastUser}
          {...(onPick
            ? {
                grantName: available ? name : null,
                onGrant: (granted: string, token: string) => setEarned({ name: granted, token }),
              }
            : {})}
        />
        <button
          type="button"
          role="radio"
          aria-checked={route === "pay"}
          className="zkm-btn-reset ww-choose-name__route"
          onClick={() => setRoute("pay")}
        >
          <span className="ww-choose-name__dot" />
          <span>Pay</span>
          <b>{PAY_PRICE}</b>
        </button>
      </div>
      {error && (
        <p className="ww-invite__error" role="alert">
          {error}
        </p>
      )}
      {route === "invite" ? (
        <InviteFriendActions
          invite={invite}
          tag={tag}
          name={available ? name : null}
          busy={busy}
          onClaim={() => void claim(true)}
          onDeposit={deposit}
        />
      ) : (
        <>
          <PrimaryGradientButton
            title={
              onPick && route === "pay"
                ? `Continue as @${available ? name : "…"}`
                : route === "pay"
                ? `Add ${PAY_PRICE} to my deposit`
                : pastUser.step === "check" && !pastUser.error
                ? "Checking…"
                : `Claim ${name ? `@${name} ` : ""}for free`
            }
            isDisabled={
              !available ||
              (route === "past-user" &&
                (pastUser.step !== "confirmed" || (onPick !== undefined && earned?.name !== name)))
            }
            isLoading={busy}
            onClick={() => {
              if (!onPick) return void claim(route === "past-user")
              if (!available || !name) return
              if (route === "past-user") {
                if (earned?.name === name) onPick(name, earned.token)
              } else onPick(name)
            }}
          />
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            disabled={busy}
            onClick={onClose}
          >
            {closeLabel}
          </button>
        </>
      )}
    </Modal>
  )
}
