import { useEffect, useRef, useState } from "react"
import { useAccount, useSignMessage } from "wagmi"
import type { Hex } from "viem"
import verifyCoinsZk from "../assets/verify-coins-zk.webp"
import verifyCoinsAztec from "../assets/verify-coins-aztec.webp"
import iconAztec from "../assets/icon-aztec.svg"
import badgeSuccess from "../assets/badge-success.webp"
import confettiPng from "../assets/confetti.png"
import { AddressInput, type LookupState } from "../components/AddressInput"
import { GradientButton, GlassPill } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { Modal, PrivacyBanner, Spinner } from "../components/Modal"
import { ReportErrorLink } from "../components/ReportError"
import { SIGN_MESSAGE } from "../../lib/eligibility/constants"
import { generateProof } from "../../lib/eligibility/prover"
import { recoverSignerAddress } from "../../lib/eligibility/prover/inputs"
import { eligibilityNullifier } from "../../lib/eligibility/prover/nullifier"
import {
  ROLE_CATEGORY,
  clearHandoffAddress,
  devLatency,
  devSignOutcome,
  ensureFreshChecker,
  isNullifierClaimed,
  lookupEligibleRoles,
  peekHandoffAddress,
  setHandoffAddress,
  submitClaim,
} from "../eligibility"
import { ROLE_ORDER, type RoleId } from "../mocks"
import { useApp } from "../state/app"
import { useInvalidateAdmission } from "../state/useAdmission"
import { useAppKit } from "../wallet/appkit"

const HELPER_SIGN_ACTIVE =
  "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. " +
  "The signature is checked in ZK, so your address is never linked to your handle and we never see it."

export type VerifyFlavor = "zk" | "aztec"

const FLAVOR: Record<
  VerifyFlavor,
  { role: RoleId; title: string; subtext: string; chipTitle: string; chipSub: string; art: string }
> = {
  zk: {
    role: "past-zk-user",
    title: "Past zk.money user",
    subtext:
      "Past zk.money users get free access. Sign with the wallet address you used on zk.money.",
    chipTitle: "Past zk.money user",
    chipSub: "Free early access",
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
  | { id: "signing" }
  | { id: "proving" }
  | { id: "submitting" }
  | { id: "success" }
  | { id: "error"; message?: string; cause?: unknown }
  | { id: "claimed" }

const BUSY_LABEL: Record<"signing" | "proving" | "submitting", string> = {
  signing: "Confirm the signature in your wallet...",
  proving: "Generating zero-knowledge proof...",
  submitting: "Submitting your proof...",
}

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
 * Both verify sub-flows (ULT-563 past zk.money user, ULT-564 Aztec sale participant), on the real
 * eligibility stack: the address (pasted, or auto-filled from the WalletConnect session) is
 * checked instantly against the downloaded Merkle tree, entirely client-side; signing produces the
 * witness for a single-category UltraHonk proof generated in a Web Worker and submitted to
 * /api/eligibility/claim. One proof covers one category; an address holding the other role too
 * claims it by repeating the flow there, and an address holding ONLY the other role gets the
 * switch prompt instead of a valid/invalid verdict.
 */
export function VerifyFlow({ flavor }: { flavor: VerifyFlavor }) {
  const { closeFlow, openFlow, markRolesVerified, refreshUser } = useApp()
  const invalidateAdmission = useInvalidateAdmission()
  const f = FLAVOR[flavor]

  const [step, setStep] = useState<Step>({ id: "entry" })
  // A switch from the other flavor's modal hands the entered address over so the lookup re-runs
  // here immediately.
  const [address, setAddress] = useState(() => peekHandoffAddress() ?? "")
  useEffect(() => clearHandoffAddress(), [])
  const [lookup, setLookup] = useState<LookupState>({ kind: "idle" })
  const lookupSeq = useRef(0)
  // What to do once the wallet finishes connecting: fill the address field, or continue to sign.
  const pendingRef = useRef<"fill" | "claim" | null>(null)

  const { address: connectedAddress, isConnected } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const { open } = useAppKit()

  // Paste or typing triggers the eligibility check automatically, no submit step. The check is
  // local (downloaded tree), so the 350ms debounce only smooths typing; bumping the sequence
  // invalidates any in-flight check.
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
        const roles = await lookupEligibleRoles(address, f.role)
        if (seq !== lookupSeq.current) return
        if (roles.length === 0) {
          setLookup({ kind: "not-found" })
        } else if (roles.includes(f.role)) {
          setLookup({ kind: "found", roles: sortRoles(roles) })
        } else {
          // Eligible, but only for the other flow: offer the switch instead of a verdict.
          setLookup({ kind: "other-category", role: roles[0] })
        }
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

  const switchFlavor = (role: RoleId) => {
    setHandoffAddress(address)
    openFlow(role === "past-zk-user" ? "verify-zk" : "verify-aztec")
  }

  // Connect row: the AppKit (WalletConnect) modal handles wallet selection; once connected, the
  // address lands in the same field the paste path uses, so the local check runs identically.
  const connectWallet = () => {
    if (isConnected && connectedAddress) {
      setAddress(connectedAddress)
      setLookup({ kind: "idle" })
    } else {
      pendingRef.current = "fill"
      open()
    }
  }

  useEffect(() => {
    if (!isConnected || !connectedAddress || !pendingRef.current) return
    const pending = pendingRef.current
    pendingRef.current = null
    if (pending === "fill") {
      setAddress(connectedAddress)
      setLookup({ kind: "idle" })
    } else {
      void claim()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, connectedAddress])

  // Sign -> prove -> submit. Granted roles come from the verified proof, never client-side state.
  const claim = async () => {
    const mocked = devSignOutcome()
    if (mocked) {
      setStep({ id: "signing" })
      await devLatency()
      setStep(mocked === "already-claimed" ? { id: "claimed" } : { id: "error" })
      return
    }

    setStep({ id: "signing" })
    let signature: Hex
    try {
      signature = (await signMessageAsync({ message: SIGN_MESSAGE })) as Hex
    } catch {
      setStep({ id: "error", message: "Signature rejected. Please try again." })
      return
    }

    try {
      // Revalidated against the live root: a tree deployed mid-session would fail the proof.
      const checker = await ensureFreshChecker()
      const signer = await recoverSignerAddress(signature)
      if (ADDRESS_RE.test(address) && signer.toLowerCase() !== address.toLowerCase()) {
        setStep({
          id: "error",
          message:
            "The connected wallet doesn't match the address you entered. Connect the wallet that owns it and try again.",
        })
        return
      }
      const category = ROLE_CATEGORY[f.role]
      if (!checker.categoriesFor(signer).includes(category)) {
        setStep({
          id: "error",
          message: `The wallet that signed isn't eligible as a ${f.title}.`,
        })
        return
      }

      // The nullifier is signature-derived, so a burned pair is knowable right here: skip the
      // expensive proving for a wallet that already claimed this category.
      if (await isNullifierClaimed(category, eligibilityNullifier(signature))) {
        setStep({ id: "claimed" })
        return
      }

      setStep({ id: "proving" })
      const result = await generateProof({ signature, category, checker })

      setStep({ id: "submitting" })
      const { awarded } = await submitClaim(result)
      if (awarded) {
        void invalidateAdmission()
        markRolesVerified([f.role])
        // A claim can earn the tag; only the session knows, so re-read it for the deposit quote.
        void refreshUser()
        setStep({ id: "success" })
      } else {
        setStep({ id: "claimed" })
      }
    } catch (err) {
      setStep({ id: "error", cause: err })
    }
  }

  const startClaim = () => {
    if (isConnected || devSignOutcome()) {
      void claim()
    } else {
      pendingRef.current = "claim"
      open()
    }
  }

  const dismissClaimed = () => {
    // Address stays populated with the inline amber warning; the (X) affordance clears it.
    setLookup({ kind: "claimed" })
    setStep({ id: "entry" })
  }

  const connectRow = (
    <button className="lcw-connect" onClick={connectWallet}>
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

  const banner = <PrivacyBanner />

  if (step.id === "signing" || step.id === "proving" || step.id === "submitting") {
    return (
      <Modal>
        {banner}
        <div className="lcw-signing">
          <Spinner />
          <p>{BUSY_LABEL[step.id]}</p>
        </div>
      </Modal>
    )
  }

  if (step.id === "success") {
    const zkSuccess = f.role === "past-zk-user"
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
              ? "You've unlocked free early access. Watch for your invitation soon."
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
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#fe708b" aria-hidden>
            <path d="M12 10.59 6.7 5.3 5.3 6.7l5.3 5.3-5.3 5.3 1.4 1.4 5.3-5.3 5.3 5.3 1.4-1.4-5.3-5.3 5.3-5.3-1.4-1.4-5.3 5.29Z" />
          </svg>
          <h2>Something went wrong</h2>
          <p>{step.message ?? "We failed to verify the signature. Try again shortly."}</p>
          <GlassPill onClick={() => setStep({ id: "entry" })}>Close</GlassPill>
          <ReportErrorLink
            context="campaign:eligibility"
            title="Eligibility claim failed"
            error={step.cause ?? step.message ?? "eligibility claim failed"}
          />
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

  const roles = lookup.kind === "found" ? lookup.roles : null

  return (
    <Modal onClose={closeFlow}>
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
          onSwitch={switchFlavor}
        />
        {roles && (
          <div className="lcw-verify__sign">
            <GradientButton onClick={startClaim}>Sign to verify</GradientButton>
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
