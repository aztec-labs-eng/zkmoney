import { useEffect, useRef, useState } from "react"
import { Spinner } from "@obsidion/web-ds"
import { useApp } from "../state/AppContext"
import { api, setActiveFlowRole, type RoleId, type RoleLookupResult } from "../mocks"
import { verify as copy } from "../copy"
import { BackButton, ModalShell } from "../components/Modal"
import { ConfettiBurst } from "../components/ConfettiBurst"
import medallionZk from "../assets/medallion-zk.webp"
import medallionAztec from "../assets/medallion-aztec.webp"
import badgeVerified from "../assets/badge-verified.webp"
import mobileDownload from "../assets/icons/mobile-download.svg"
import copyStack from "../assets/icons/copy-stack.svg"
import coinsLine from "../assets/icons/coins-line.svg"
import aztecSymbol from "../assets/icons/aztec-symbol.svg"
import walletRainbow from "../assets/wallet-rainbow.png"
import walletMetamask from "../assets/wallet-metamask.png"
import walletCoinbase from "../assets/wallet-coinbase.png"
import walletWalletconnect from "../assets/wallet-walletconnect.png"

const WALLETS = [
  { name: "Rainbow", logo: walletRainbow },
  { name: "MetaMask", logo: walletMetamask },
  { name: "Coinbase", logo: walletCoinbase },
  { name: "Wallet Connect", logo: walletWalletconnect },
]

type View = "entry" | "wallets" | "signing" | "success" | "error" | "claimed"

const ROLE_TAGS: Record<RoleId, string> = {
  pastZkMoneyUser: copy.roleTagPastUser,
  aztecSaleParticipant: copy.roleTagAztecSale,
}

/** Truncated address per ULT-563: de-emphasised 0x, first 4 and last 5 chars highlighted, no brackets. */
function AddressDisplay({ address }: { address: string }) {
  const a = address.trim()
  if (!a.startsWith("0x") || a.length < 20) return <>{a}</>
  return (
    <>
      <span className="lc-addr__dim">0x</span>
      <strong>{a.slice(2, 6)}</strong>
      {a.slice(6, 13)}...{a.slice(-9, -5)}
      <strong>{a.slice(-5)}</strong>
    </>
  )
}

/** ULT-563 / ULT-564 — shared verification flow; `role` picks copy, medallion, and default lookup. */
export function VerifyFlow({ role }: { role: RoleId }) {
  const app = useApp()
  const roleCopy = role === "pastZkMoneyUser" ? copy.pastUser : copy.aztecSale
  const [view, setView] = useState<View>("entry")
  const [banner, setBanner] = useState(true)
  const [address, setAddress] = useState("")
  const [lookup, setLookup] = useState<"idle" | "loading" | RoleLookupResult>("idle")
  const [claimedInline, setClaimedInline] = useState(false)
  const [editing, setEditing] = useState(false)
  // Where signing was started from, so error "Close" can return there.
  const signOrigin = useRef<"entry" | "wallets">("entry")
  const [successRoles, setSuccessRoles] = useState<RoleId[]>([])
  const lookupSeq = useRef(0)

  useEffect(() => setActiveFlowRole(role), [role])

  const runLookup = async (value: string) => {
    setClaimedInline(false)
    if (value.trim().length < 10) {
      setLookup("idle")
      return
    }
    const seq = ++lookupSeq.current
    setLookup("loading")
    const result = await api.lookupRoles(value)
    if (seq === lookupSeq.current) setLookup(result)
  }

  // Paste triggers the lookup automatically; typing does too (debounced), so there is no submit step.
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined)
  const onAddressChange = (value: string) => {
    setAddress(value)
    setClaimedInline(false)
    clearTimeout(debounce.current)
    debounce.current = setTimeout(() => runLookup(value), 450)
  }

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) {
        setAddress(text)
        clearTimeout(debounce.current)
        runLookup(text)
      }
    } catch {
      // Clipboard permission denied — the user can paste into the input directly.
    }
  }

  const clearAddress = () => {
    lookupSeq.current++
    clearTimeout(debounce.current)
    setAddress("")
    setLookup("idle")
    setClaimedInline(false)
  }

  const sign = async (origin: "entry" | "wallets") => {
    signOrigin.current = origin
    const roles = origin === "entry" && lookup !== "idle" && lookup !== "loading" && lookup.status === "found" ? lookup.roles : [role]
    setView("signing")
    const result = await api.signToVerify(origin === "entry" ? { address } : { wallet: "walletconnect" }, roles)
    if (result.status === "verified") {
      app.markRolesVerified(result.roles)
      setSuccessRoles(result.roles)
      setView("success")
    } else if (result.status === "alreadyClaimed") {
      setView("claimed")
    } else {
      setView("error")
    }
  }

  // Already-claimed dismissal: back to the form with the address kept and the inline amber warning.
  // Wallet-connect path has no field to fall back to (design gap, flagged in ULT-563) → entry default.
  const dismissClaimed = () => {
    if (signOrigin.current === "entry") {
      setClaimedInline(true)
      setLookup("idle")
      setView("entry")
    } else {
      clearAddress()
      setView("entry")
    }
  }

  const found = lookup !== "idle" && lookup !== "loading" && lookup.status === "found" ? lookup : null
  const notFound = lookup !== "idle" && lookup !== "loading" && lookup.status === "notFound"
  const fieldState = claimedInline ? "claimed" : notFound ? "error" : found ? "found" : "default"
  const showFormatted = !editing && address.trim().length >= 20

  const chrome = { banner: banner && (view === "entry" || view === "wallets" || view === "signing"), onClose: app.closeModal }

  if (view === "success") {
    const successCopy = successRoles.includes("pastZkMoneyUser") ? copy.pastUser : copy.aztecSale
    return (
      <ModalShell onClose={app.closeModal} className="lc-result">
        <ConfettiBurst />
        <img className="lc-result__badge" src={badgeVerified} alt="" />
        <h2 className="lc-modal-title">{successCopy.successTitle}</h2>
        <p className="lc-modal-body">{successCopy.successBody}</p>
        <button type="button" className="lc-glass-btn" onClick={app.closeModal}>
          {copy.backToDashboard} →
        </button>
      </ModalShell>
    )
  }

  if (view === "error") {
    return (
      <ModalShell className="lc-result">
        <span className="lc-result__x">✕</span>
        <h2 className="lc-modal-title">{copy.errorTitle}</h2>
        <p className="lc-modal-body">{copy.errorBody}</p>
        <button type="button" className="lc-glass-btn" onClick={() => setView(signOrigin.current)}>
          {copy.errorClose}
        </button>
      </ModalShell>
    )
  }

  if (view === "claimed") {
    return (
      <ModalShell className="lc-result">
        <span className="lc-result__info">i</span>
        <h2 className="lc-modal-title">{copy.claimedTitle}</h2>
        <p className="lc-modal-body">{copy.claimedBody}</p>
        <button type="button" className="lc-glass-btn" onClick={dismissClaimed}>
          {copy.claimedCta}
        </button>
      </ModalShell>
    )
  }

  if (view === "signing") {
    return (
      <ModalShell banner={chrome.banner} onBannerClose={() => setBanner(false)} className="lc-signing">
        <Spinner size={40} color="#7a3bff" />
        <p className="lc-modal-body lc-signing__text">{copy.signing}</p>
      </ModalShell>
    )
  }

  if (view === "wallets") {
    return (
      <ModalShell banner={chrome.banner} onBannerClose={() => setBanner(false)} onClose={app.closeModal} className="lc-wallets">
        <BackButton className="lc-wallets__back" onClick={() => setView("entry")} />
        <p className="lc-field__label lc-wallets__label">{copy.walletListLabel}</p>
        <div className="lc-wallets__list">
          {WALLETS.map((w) => (
            <button key={w.name} type="button" className="lc-wallets__row" onClick={() => sign("wallets")}>
              <img src={w.logo} alt="" width={40} height={40} />
              <span>{w.name}</span>
            </button>
          ))}
        </div>
        <p className="lc-helper">
          <span className="lc-helper__icon">i</span>
          {copy.signatureHelperWalletPicker}
        </p>
      </ModalShell>
    )
  }

  return (
    <ModalShell banner={chrome.banner} onBannerClose={() => setBanner(false)} onClose={app.closeModal} className="lc-verify">
      <div className="lc-verify__medallion">
        <img className="lc-verify__medallion-img" src={role === "pastZkMoneyUser" ? medallionZk : medallionAztec} alt="" />
        <span className="lc-verify__chip">
          <span className="lc-verify__chip-icon">
            <img src={role === "pastZkMoneyUser" ? coinsLine : aztecSymbol} alt="" width={15} height={15} />
          </span>
          <span className="lc-verify__chip-text">
            <strong>{roleCopy.chipTitle}</strong>
            <span>{roleCopy.chipSubtext}</span>
          </span>
        </span>
      </div>
      <h2 className="lc-modal-title">{roleCopy.title}</h2>
      <p className="lc-modal-body">{roleCopy.subtext}</p>

      <button type="button" className="lc-verify__wallet-row" onClick={() => setView("wallets")}>
        <span className="lc-verify__wallet-icon">
          <img src={mobileDownload} alt="" width={24} height={24} />
        </span>
        <span className="lc-verify__wallet-text">
          <strong>{copy.walletCta}</strong>
          <span>{copy.walletHelper}</span>
        </span>
        <span className="lc-verify__chevron">›</span>
      </button>

      <div className="lc-or">
        <hr />
        <span>or</span>
        <hr />
      </div>

      <div className={`lc-field lc-field--${fieldState}`}>
        <label className="lc-field__label" htmlFor="lc-address">
          {address.trim() ? copy.addressLabelFilled : copy.addressLabelEmpty}
        </label>
        <div className="lc-field__box">
          {showFormatted && (
            <span className="lc-addr" onClick={() => setEditing(true)}>
              <AddressDisplay address={address} />
            </span>
          )}
          <input
            id="lc-address"
            style={showFormatted ? { opacity: 0, position: "absolute", pointerEvents: "none" } : undefined}
            placeholder={copy.addressPlaceholder}
            value={address}
            spellCheck={false}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onChange={(e) => onAddressChange(e.target.value)}
            onPaste={(e) => {
              const text = e.clipboardData.getData("text")
              if (text) {
                e.preventDefault()
                setAddress(text)
                clearTimeout(debounce.current)
                runLookup(text)
              }
            }}
          />
          {lookup === "loading" && <Spinner size={16} />}
          {found && <span className="lc-field__check">✓</span>}
          {(notFound || claimedInline) && (
            <button type="button" className="lc-field__clear" aria-label="Clear address" onClick={clearAddress}>
              ×
            </button>
          )}
          {fieldState === "default" && lookup !== "loading" && (
            <button type="button" className="lc-pill-btn lc-pill-btn--small" onClick={pasteFromClipboard}>
              {copy.paste}
              <img src={copyStack} alt="" width={12} height={12} />
            </button>
          )}
        </div>
        {notFound && <p className="lc-field__message lc-field__message--error">{copy.roleNotFound}</p>}
        {claimedInline && <p className="lc-field__message lc-field__message--claimed">{copy.claimedInline}</p>}
      </div>

      {found && (
        <div className="lc-roles-card">
          <p className="lc-roles-card__title">{found.roles.length === 2 ? copy.twoRolesFound : copy.oneRoleFound}</p>
          {found.roles.map((r) => (
            <p key={r} className="lc-roles-card__tag">
              {ROLE_TAGS[r]}
            </p>
          ))}
        </div>
      )}

      {found && (
        <>
          <button type="button" className="lc-cta lc-cta--gradient lc-verify__sign" onClick={() => sign("entry")}>
            {copy.signCta}
          </button>
          <p className="lc-helper">
            <span className="lc-helper__icon">i</span>
            {copy.signatureHelperSignActive}
          </p>
        </>
      )}
    </ModalShell>
  )
}
