import { useCallback, useEffect, useRef, useState } from "react"
import { Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { AddressField, type AddressFieldStatus } from "../components/AddressField"
import { Confetti } from "../components/Confetti"
import { DiamondIcon } from "../components/icons"
import { Modal, ModalBack } from "../components/Modal"
import { PrivacyBanner } from "../components/PrivacyBanner"
import type { DevOverrides } from "../campaign/devHarness"
import { QUEUE, SIGNATURE_HELPER, VERIFY_AZTEC, VERIFY_SHARED, VERIFY_ZK_MONEY } from "../copy"
import { isAddressLike } from "../lib/address"
import { fetchRoleLookup, submitSignature } from "../mocks/hooks"
import type { RoleId } from "../mocks"
import zkMoneyIcon from "../assets/zkMoneyIcon.png"

const WALLETS = ["Rainbow", "MetaMask", "Coinbase", "Wallet Connect"] as const

/** Where "Close" on the signature error returns to. */
type Step = "entry" | "walletList" | "signing" | "success" | "errorSignature" | "errorClaimed"

export interface VerifyModalProps {
  /** Which row the user entered from. Only affects the copy, never the outcome. */
  flow: RoleId
  dev: DevOverrides
  /** Records every role the signature covered. A dual-role address flips both rows. */
  onVerified: (roles: readonly RoleId[]) => void
  onClose: () => void
}

/**
 * The verify flow for both roles. Two ways in — connect a wallet, or look up an address first —
 * and both converge on the same signing step.
 */
export function VerifyModal({ flow, dev, onVerified, onClose }: VerifyModalProps) {
  const copy = flow === "pastZkMoney" ? VERIFY_ZK_MONEY : VERIFY_AZTEC
  const [step, setStep] = useState<Step>("entry")
  const [returnTo, setReturnTo] = useState<"entry" | "walletList">("entry")
  const [bannerVisible, setBannerVisible] = useState(true)
  const [address, setAddress] = useState("")
  const [status, setStatus] = useState<AddressFieldStatus>({ kind: "empty" })
  const [verifiedRoles, setVerifiedRoles] = useState<readonly RoleId[]>([])
  const lookupToken = useRef(0)

  // Pasting or typing a complete address looks it up on its own; there is no submit control.
  useEffect(() => {
    const value = address.trim()
    if (!isAddressLike(value)) {
      // Keep the residual claimed warning until the field is actually cleared.
      setStatus((current) =>
        current.kind === "claimed" && value.length > 0 ? current : { kind: "empty" },
      )
      return
    }
    const token = ++lookupToken.current
    setStatus({ kind: "loading" })
    void fetchRoleLookup(value, dev).then((result) => {
      if (token !== lookupToken.current) return
      setStatus(
        result.kind === "found" ? { kind: "found", roles: result.roles } : { kind: "notFound" },
      )
    })
  }, [address, dev])

  const sign = useCallback(
    async (from: "entry" | "walletList") => {
      setReturnTo(from)
      setStep("signing")
      const roles =
        status.kind === "found"
          ? status.roles
          : // The connect-wallet path skips lookup, so the wallet's roles are only known at
            // signing. The entered flow's role is the floor.
            [flow]
      const outcome = await submitSignature(address, dev)
      if (outcome === "signatureFailed") return setStep("errorSignature")
      if (outcome === "alreadyClaimed") return setStep("errorClaimed")
      setVerifiedRoles(roles)
      onVerified(roles)
      setStep("success")
    },
    [address, dev, flow, onVerified, status],
  )

  const clearAddress = () => {
    lookupToken.current++
    setAddress("")
    setStatus({ kind: "empty" })
  }

  const art =
    flow === "pastZkMoney" ? (
      <img src={zkMoneyIcon} alt="" width={64} height={64} />
    ) : (
      <span className="lc-verify__diamond">
        <DiamondIcon size={44} />
      </span>
    )

  if (step === "signing") {
    return (
      <Modal title={VERIFY_SHARED.signing} dismissOnScrim={false} width={320}>
        <div className="lc-verify lc-verify--status">
          {bannerVisible && <PrivacyBanner onDismiss={() => setBannerVisible(false)} />}
          <Spinner size={26} color="var(--purple-400)" />
          <p className="lc-verify__statusText">{VERIFY_SHARED.signing}</p>
        </div>
      </Modal>
    )
  }

  if (step === "success") {
    // A dual-role address always lands on the zk.money screen: it is the higher-priority role,
    // whichever row the user came in from.
    const success = verifiedRoles.includes("pastZkMoney") ? VERIFY_ZK_MONEY : VERIFY_AZTEC
    return (
      <Modal title={success.successTitle} onClose={onClose} width={330}>
        <Confetti />
        <div className="lc-verify lc-verify--success">
          <span className="lc-share__seal" aria-hidden="true">
            <Icon name="check" size={30} color="#fff" strokeWidth={3} />
          </span>
          <h2 className="lc-share__title">{success.successTitle}</h2>
          <p className="lc-share__body">{success.successBody}</p>
          <button type="button" className="lc-link" onClick={onClose}>
            {VERIFY_SHARED.backToDashboard} <Icon name="arrow-right" size={10} />
          </button>
        </div>
      </Modal>
    )
  }

  if (step === "errorSignature") {
    return (
      <Modal title={VERIFY_SHARED.errorTitle} onClose={onClose} width={310}>
        <div className="lc-verify lc-verify--status">
          <Icon name="x" size={26} color="var(--accent-pink)" strokeWidth={2.6} />
          <h2 className="lc-verify__errorTitle">{VERIFY_SHARED.errorTitle}</h2>
          <p className="lc-verify__statusText">{VERIFY_SHARED.errorBody}</p>
          <button type="button" className="lc-pillbutton" onClick={() => setStep(returnTo)}>
            {VERIFY_SHARED.errorCta}
          </button>
        </div>
      </Modal>
    )
  }

  if (step === "errorClaimed") {
    return (
      // Blocking: the only way out is the CTA, which is also the first time the user learns of
      // the conflict. Claim status comes from a nullifier check against the signature, so no
      // lookup could have surfaced it earlier.
      <Modal title={VERIFY_SHARED.claimedTitle} dismissOnScrim={false} width={310}>
        <div className="lc-verify lc-verify--status">
          <span className="lc-verify__warnMark" aria-hidden="true">
            <Icon name="alert-circle" size={22} color="var(--accent-gold)" />
          </span>
          <h2 className="lc-verify__errorTitle">{VERIFY_SHARED.claimedTitle}</h2>
          <p className="lc-verify__statusText">{VERIFY_SHARED.claimedBody}</p>
          <button
            type="button"
            className="lc-pillbutton"
            onClick={() => {
              // Return to the form with the address still populated and the inline warning
              // showing. On the connect-wallet path there is no address to fall back to — that
              // state is an acknowledged design gap, so the warning stands alone above an empty
              // field.
              setStatus({ kind: "claimed" })
              setStep("entry")
            }}
          >
            {VERIFY_SHARED.claimedCta}
          </button>
        </div>
      </Modal>
    )
  }

  if (step === "walletList") {
    return (
      <Modal title={copy.title} onClose={onClose} width={330}>
        <div className="lc-verify">
          {bannerVisible && <PrivacyBanner onDismiss={() => setBannerVisible(false)} />}
          <div className="lc-verify__heading">
            {/* Back keeps any address already typed. */}
            <ModalBack onClick={() => setStep("entry")} />
          </div>
          <ul className="lc-wallets">
            {WALLETS.map((wallet) => (
              <li key={wallet}>
                <button
                  type="button"
                  className="lc-wallets__item"
                  onClick={() => void sign("walletList")}
                >
                  <Icon name="wallet" size={16} />
                  {wallet}
                </button>
              </li>
            ))}
          </ul>
          <p className="lc-verify__helper">
            <Icon name="info-circle" size={12} />
            {SIGNATURE_HELPER.walletPicker}
          </p>
        </div>
      </Modal>
    )
  }

  const roleFound = status.kind === "found"
  return (
    <Modal title={copy.title} onClose={onClose} width={330}>
      <div className="lc-verify">
        {bannerVisible && <PrivacyBanner onDismiss={() => setBannerVisible(false)} />}

        {/* The artwork and pitch collapse away once a role is found, to make room for the
            result and the sign CTA. */}
        {!roleFound && (
          <>
            <span className="lc-verify__art" aria-hidden="true">
              {art}
            </span>
            {flow === "aztecSale" && (
              <span className="lc-verify__chip">
                <span className="lc-invite__chip-title">{VERIFY_AZTEC.roleTag}</span>
                <span className="lc-invite__chip-reward">{VERIFY_AZTEC.chipReward}</span>
              </span>
            )}
          </>
        )}

        <h2 className="lc-verify__title">{copy.title}</h2>
        <p className="lc-verify__subtext">{copy.subtext}</p>

        <button
          type="button"
          className={`lc-connect${roleFound ? " lc-connect--collapsed" : ""}`}
          onClick={() => setStep("walletList")}
        >
          <span className="lc-connect__mark">
            <Icon name="wallet" size={15} />
          </span>
          <span className="lc-connect__text">
            <span className="lc-connect__title">{VERIFY_SHARED.walletCta}</span>
            {!roleFound && <span className="lc-connect__helper">{VERIFY_SHARED.walletHelper}</span>}
          </span>
          <Icon name="chevron-right" size={11} />
        </button>

        <p className="lc-verify__or">{VERIFY_SHARED.or}</p>

        <AddressField
          value={address}
          onChange={setAddress}
          onClear={clearAddress}
          status={status}
        />

        {roleFound && (
          <>
            <PrimaryGradientButton
              title={VERIFY_SHARED.signCta}
              onClick={() => void sign("entry")}
            />
            {/* Intentionally a different string from the wallet-picker variant. */}
            <p className="lc-verify__helper">
              <Icon name="info-circle" size={12} />
              {SIGNATURE_HELPER.signActive}
            </p>
          </>
        )}

        {flow === "pastZkMoney" && !roleFound && (
          <p className="lc-verify__reward">{QUEUE.rewardEarlyAccess}</p>
        )}
      </div>
    </Modal>
  )
}
