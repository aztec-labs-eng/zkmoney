import { useEffect, useRef, useState } from "react"
import verifyCoinsZk from "../assets/verify-coins-zk.png"
import verifyCoinsAztec from "../assets/verify-coins-aztec.png"
import iconAztec from "../assets/icon-aztec.svg"
import badgeSuccess from "../assets/badge-success.png"
import confettiPng from "../assets/confetti.png"
import { AddressInput, type LookupState } from "../components/AddressInput"
import { GradientButton, GlassPill } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { BackButton, Modal, PrivacyBanner, Spinner } from "../components/Modal"
import walletRainbow from "../assets/wallet-rainbow.png"
import walletMetamask from "../assets/wallet-metamask.png"
import walletCoinbase from "../assets/wallet-coinbase.png"
import walletWalletconnect from "../assets/wallet-walletconnect.png"
import { lookupRoles, ROLE_ORDER, signToVerify, type RoleId, type WalletId } from "../mocks"
import { useApp } from "../state/app"

// The two signature helper strings are intentionally different (ULT-563); do not unify.
const HELPER_WALLET_PICKER =
  "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. " +
  "The signature is checked in ZK, so your address is never linked to your handle because we never see it."
const HELPER_SIGN_ACTIVE =
  "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. " +
  "The signature is checked in ZK, so your address is never linked to your handle and we never see it."

const WALLETS: Array<{ id: WalletId; name: string; icon: string }> = [
  { id: "rainbow", name: "Rainbow", icon: walletRainbow },
  { id: "metamask", name: "MetaMask", icon: walletMetamask },
  { id: "coinbase", name: "Coinbase", icon: walletCoinbase },
  { id: "walletconnect", name: "Wallet Connect", icon: walletWalletconnect },
]

export type VerifyFlavor = "zk" | "aztec"

const FLAVOR: Record<
  VerifyFlavor,
  { role: RoleId; title: string; subtext: string; chipTitle: string; chipSub: string; art: string }
> = {
  zk: {
    role: "past-zk-user",
    title: "Past zk.money user",
    subtext: "Sign with the wallet address you used on zk.money",
    chipTitle: "Past zk.money user",
    chipSub: "Early access",
    art: verifyCoinsZk,
  },
  aztec: {
    role: "aztec-sale",
    title: "$AZTEC sale participant",
    subtext: "Sign with the wallet you used on the $AZTEC token sale",
    chipTitle: "$AZTEC sale participant",
    chipSub: "Jump queue",
    art: verifyCoinsAztec,
  },
}

/** Complete EVM address; partial or malformed input never reaches the lookup. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

type Step =
  | { id: "entry" }
  | { id: "wallets" }
  | { id: "signing"; from: "address" | "wallet" }
  | { id: "success"; roles: RoleId[] }
  | { id: "error"; from: "address" | "wallet" }
  | { id: "claimed"; from: "address" | "wallet" }

function sortRoles(roles: RoleId[]): RoleId[] {
  return [...roles].sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b))
}

function VerifyChip({ flavor }: { flavor: VerifyFlavor }) {
  const f = FLAVOR[flavor]
  return (
    <span className={`lcw-verify__chip lcw-verify__chip--${flavor}`}>
      <span className="lcw-verify__chip-icon">
        {flavor === "zk" ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="#fdfdfd" aria-hidden>
            <path d="M14 2a8 8 0 0 1 3.29 15.29A8 8 0 1 1 6.7 6.7 8 8 0 0 1 14 2Zm-4 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm4-4a6 6 0 0 0-5.14 2.9 8 8 0 0 1 8.24 8.24A6 6 0 0 0 14 4Z" />
          </svg>
        ) : (
          <img src={iconAztec} width="15" height="15" alt="" />
        )}
      </span>
      <span className="lcw-verify__chip-text">
        <b>{f.chipTitle}</b>
        <i>{f.chipSub}</i>
      </span>
    </span>
  )
}

/**
 * Both verify sub-flows (ULT-563 past zk.money user, ULT-564 Aztec sale participant). One
 * signature verifies every role the address holds; a dual-role result always lands on the
 * zk-flavored success screen regardless of entry point.
 */
export function VerifyFlow({ flavor }: { flavor: VerifyFlavor }) {
  const { closeFlow, markRolesVerified } = useApp()
  const f = FLAVOR[flavor]

  const [step, setStep] = useState<Step>({ id: "entry" })
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [address, setAddress] = useState("")
  const [lookup, setLookup] = useState<LookupState>({ kind: "idle" })
  const lookupSeq = useRef(0)

  // Paste or typing triggers the role lookup automatically, no submit step. Bumping the sequence
  // invalidates any in-flight lookup, which the timer cleanup alone cannot cancel.
  useEffect(() => {
    if (step.id !== "entry") return
    if (lookup.kind === "claimed") {
      lookupSeq.current++
      return
    }
    if (!ADDRESS_RE.test(address)) {
      lookupSeq.current++
      setLookup({ kind: "idle" })
      return
    }
    const seq = ++lookupSeq.current
    setLookup({ kind: "loading" })
    const timer = setTimeout(async () => {
      try {
        const result = await lookupRoles(address, f.role)
        if (seq !== lookupSeq.current) return
        setLookup(
          result.kind === "found"
            ? { kind: "found", roles: sortRoles(result.roles) }
            : { kind: "not-found" },
        )
      } catch {
        if (seq === lookupSeq.current) setLookup({ kind: "error" })
      }
    }, 350)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, step.id])

  const clearAddress = () => {
    setAddress("")
    setLookup({ kind: "idle" })
  }

  // Granted roles come from the sign response, not from the lookup panel or the entry flavor.
  // Real wallet requests can reject (user declines, transport drops); the signing modal has no
  // close, so a rejection must land on the error step rather than strand the spinner.
  const sign = async (from: "address" | "wallet") => {
    setStep({ id: "signing", from })
    try {
      const result = await signToVerify(f.role)
      if (result.outcome === "success") {
        markRolesVerified(result.roles)
        setStep({ id: "success", roles: result.roles })
      } else if (result.outcome === "already-claimed") {
        setStep({ id: "claimed", from })
      } else {
        setStep({ id: "error", from })
      }
    } catch {
      setStep({ id: "error", from })
    }
  }

  // Connect-wallet path skips address search; roles resolve at signature time.
  const signWithWallet = () => void sign("wallet")

  const dismissClaimed = () => {
    if (step.id !== "claimed") return
    if (step.from === "address") {
      // Address stays populated with the inline amber warning; the (X) affordance clears it.
      setLookup({ kind: "claimed" })
      setStep({ id: "entry" })
    } else {
      // Post-dismissal state on the connect-wallet path is an open design gap; fall back to the
      // default entry state.
      setStep({ id: "entry" })
    }
  }

  const connectRow = (
    <button className="lcw-connect" onClick={() => setStep({ id: "wallets" })}>
      <span className="lcw-connect__icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="#fff" aria-hidden>
          <path d="M7 4v16h10V4H7ZM5 3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3Zm7 14a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm1-9v3h2l-3 3.5L9 11h2V8h2Z" />
        </svg>
      </span>
      <span className="lcw-connect__text">
        <b>Connect your mobile wallet</b>
        <span>Use WalletConnect, Rainbow, or MetaMask</span>
      </span>
      <svg
        className="lcw-connect__chevron"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden
      >
        <path d="M6 4l4 4-4 4" stroke="#bfc2d7" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>
  )

  const banner = !bannerDismissed && <PrivacyBanner onDismiss={() => setBannerDismissed(true)} />
  // The sheet close and the banner dismiss occupy the same top-right spot; while the banner is up,
  // its dismiss is the only close control so the click hits what the user sees.
  const sheetClose = bannerDismissed ? closeFlow : undefined

  if (step.id === "signing") {
    return (
      <Modal>
        {banner}
        <div className="lcw-signing">
          <Spinner />
          <p>Confirm the signature in your wallet...</p>
        </div>
      </Modal>
    )
  }

  if (step.id === "success") {
    const zkSuccess = step.roles.includes("past-zk-user")
    return (
      <Modal className="lcw-sheet--result" onClose={closeFlow}>
        <img className="lcw-sheet__confetti" src={confettiPng} alt="" />
        <ConfettiBurst pieces={80} />
        <div className="lcw-result">
          <img className="lcw-result__badge" src={badgeSuccess} alt="" />
          <h2>
            {zkSuccess ? "Welcome back zk.money friend!" : "You verified as an Aztec contributor!"}
          </h2>
          <p>
            {zkSuccess
              ? "You've unlocked Early access. Watch for your invitation soon."
              : "You've jumped the queue. Watch for your invitation soon."}
          </p>
          <GlassPill onClick={closeFlow}>
            Back to dashboard
            <span aria-hidden> →</span>
          </GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "error") {
    const back: Step = step.from === "wallet" ? { id: "wallets" } : { id: "entry" }
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#fe708b" aria-hidden>
            <path d="M12 10.59 6.7 5.3 5.3 6.7l5.3 5.3-5.3 5.3 1.4 1.4 5.3-5.3 5.3 5.3 1.4-1.4-5.3-5.3 5.3-5.3-1.4-1.4-5.3 5.29Z" />
          </svg>
          <h2>Something went wrong</h2>
          <p>We failed to verify the signature. Try again shortly.</p>
          <GlassPill onClick={() => setStep(back)}>Close</GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "claimed") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#eed04e" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1 8v7h2v-7h-2Zm0-3v2h2V7h-2Z" />
          </svg>
          <h2>This address has already been claimed</h2>
          <p>Please try verifying using a different address.</p>
          <GlassPill onClick={dismissClaimed}>Try another address</GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "wallets") {
    return (
      <Modal onClose={sheetClose}>
        {banner}
        <div className="lcw-wallets">
          <BackButton onClick={() => setStep({ id: "entry" })} />
          <p className="lcw-wallets__label">Connect your mobile wallet</p>
          {WALLETS.map((wallet) => (
            <button key={wallet.id} className="lcw-wallets__item" onClick={signWithWallet}>
              <img src={wallet.icon} alt="" />
              <b>{wallet.name}</b>
            </button>
          ))}
          <p className="lcw-helper">
            <InfoGlyph />
            {HELPER_WALLET_PICKER}
          </p>
        </div>
      </Modal>
    )
  }

  const roles = lookup.kind === "found" ? lookup.roles : null

  return (
    <Modal onClose={sheetClose}>
      {banner}
      <div className="lcw-verify">
        <div className="lcw-verify__art">
          <img className={`lcw-verify__img lcw-verify__img--${flavor}`} src={f.art} alt="" />
          <VerifyChip flavor={flavor} />
        </div>
        <h2 className="lcw-verify__title">{f.title}</h2>
        <p className="lcw-verify__subtext">{f.subtext}</p>
        {connectRow}
        <div className="lcw-or">
          <hr />
          <span>or</span>
          <hr />
        </div>
        <AddressInput
          address={address}
          state={lookup}
          onAddress={setAddress}
          onClear={clearAddress}
        />
        {roles && (
          <div className="lcw-verify__sign">
            <GradientButton onClick={() => void sign("address")}>Sign to verify</GradientButton>
            <p className="lcw-helper">
              <InfoGlyph />
              {HELPER_SIGN_ACTIVE}
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}

function InfoGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="#bfc2d7" aria-hidden>
      <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm1 9h-2v6h2v-6Zm0-4h-2v2h2V7Z" />
    </svg>
  )
}
