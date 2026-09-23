import { useState } from "react"
import { Navigate, useLocation, useNavigate } from "react-router-dom"
import { GradientText, Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { fireEvent } from "../../lib/analytics"
import {
  PRIVACY_LABEL,
  WITHDRAW_METHODS,
  type PrivacyLevel,
  type WithdrawMethod,
} from "./withdrawMethods"

const HIDE_PRIMER_KEY = "webwallet.hide-withdraw-privacy-primer"

export function isWithdrawPrivacyPrimerHidden(): boolean {
  return localStorage.getItem(HIDE_PRIMER_KEY) === "true"
}

export function hideWithdrawPrivacyPrimer(): void {
  localStorage.setItem(HIDE_PRIMER_KEY, "true")
}

export function PrivacyPill({ level }: { level: PrivacyLevel }) {
  return (
    <span className={`ww-wmethod__pill ww-wmethod__pill--${level}`}>
      <Icon name="shield-check" size={12} />
      {PRIVACY_LABEL[level]}
    </span>
  )
}

/** Why a fresh destination is the default, shown until dismissed for good. */
function WithdrawPrivacyPrimer({ onClose }: { onClose: () => void }) {
  const [dontShowAgain, setDontShowAgain] = useState(true)
  const close = () => {
    if (dontShowAgain) hideWithdrawPrivacyPrimer()
    onClose()
  }
  return (
    <Modal
      variant="bare"
      label="Withdrawals private by default"
      className="ww-deposit-warning ww-wprimer"
      onClose={close}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
      </div>
      <span className="ww-deposit__connect-icon ww-deposit-warning__icon">
        <Icon name="lock-shield" size={32} color="#fff" />
      </span>
      <GradientText size={24} weight={700}>
        Withdrawals
        <br />
        private by default
      </GradientText>
      <p className="ww-wprimer__body">
        Fund a fresh address every time you withdraw to keep your transactions private. It stops
        your addresses from being linked together.
      </p>
      <div className="ww-deposit-warning__actions">
        <label className="ww-deposit-warning__again">
          <input
            type="checkbox"
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
          />
          Don't show this again
        </label>
        <PrimaryGradientButton title="Got it!" onClick={close} style={{ width: 166, height: 48 }} />
      </div>
    </Modal>
  )
}

function WithdrawMethodCard({ method, onPick }: { method: WithdrawMethod; onPick: () => void }) {
  return (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ww-wmethod${
        method.recommended ? " ww-wmethod--recommended" : ""
      }`}
      onClick={onPick}
    >
      <span
        className={`ww-deposit__connect-icon${method.imagePlain ? " ww-wmethod__icon--plain" : ""}`}
      >
        {method.image ? (
          <img src={method.image} alt="" width={24} height={24} />
        ) : (
          <Icon name={method.icon} size={24} color="#fff" />
        )}
      </span>
      <span className="ww-wmethod__text">
        <b>{method.title}</b>
        <span>{method.body}</span>
        <span className="ww-wmethod__pills">
          {method.recommended && (
            <span className="ww-wmethod__pill ww-wmethod__pill--recommended">Recommended</span>
          )}
          <PrivacyPill level={method.privacy} />
        </span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
    </button>
  )
}

/**
 * The Withdraw entry point: pick how the L1 destination is chosen, each card stating what it costs
 * in privacy. A contact's Withdraw button arrives with a recipient and skips straight to the address
 * form.
 */
export function WithdrawMethodScreen() {
  const navigate = useNavigate()
  const location = useLocation()
  const prefill = (location.state ?? {}) as { recipient?: string }
  const [primerOpen, setPrimerOpen] = useState(() => !isWithdrawPrivacyPrimerHidden())

  if (prefill.recipient) return <Navigate to="/withdraw/address" replace state={location.state} />

  const pick = (method: WithdrawMethod) => {
    fireEvent("withdraw_method_selected", { method: method.id })
    navigate(method.path)
  }

  return (
    <div className="ww-panel ww-deposit ww-withdraw ww-wmethods">
      <div className="ww-deposit__stealth">
        <GradientText size={24} weight={700}>
          Select withdrawal method
        </GradientText>
        <div className="ww-wmethods__list">
          {WITHDRAW_METHODS.map((method) => (
            <WithdrawMethodCard key={method.id} method={method} onPick={() => pick(method)} />
          ))}
        </div>
        <p className="ww-wmethods__note">
          Network fees apply. The exact fee is shown before you confirm.
        </p>
      </div>
      {primerOpen && <WithdrawPrivacyPrimer onClose={() => setPrimerOpen(false)} />}
    </div>
  )
}
