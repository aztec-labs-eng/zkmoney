import { useEffect, useRef, useState } from "react"
import { useAccount, useSignMessage } from "wagmi"
import type { Hex } from "viem"
import isNetworkError from "is-network-error"
import verifyCoinsZk from "../assets/verify-coins-zk.webp"
import { AddressInput, type LookupState } from "../components/AddressInput"
import { GradientButton, GlassPill } from "../components/Chrome"
import { Modal, PrivacyBanner, Spinner } from "../components/Modal"
import { ReportErrorLink } from "../components/ReportError"
import { SIGN_MESSAGE } from "../../lib/eligibility/constants"
import { generateProof, ProofNetworkError } from "../../lib/eligibility/prover"
import { recoverSignerAddress } from "../../lib/eligibility/prover/inputs"
import { eligibilityNullifier } from "../../lib/eligibility/prover/nullifier"
import {
  ClaimRateLimitedError,
  ROLE_CATEGORY,
  devLatency,
  devSignOutcome,
  ensureFreshChecker,
  isAddressKnownClaimed,
  isNullifierClaimed,
  lookupEligibleRoles,
  prefetchEligibilityTree,
  rememberClaimedAddress,
  submitClaim,
  SignedOutError,
} from "../eligibility"
import { useApp } from "../state/app"
import { useInvalidateAdmission } from "../state/useAdmission"
import { useAppKit } from "../wallet/appkit"

const HELPER_SIGN_ACTIVE =
  "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds. " +
  "The signature is checked in ZK, so your address is never linked to your tag and we never see it."

function retryLaterMessage(retryAfterSec: number | null): string {
  if (!retryAfterSec) return "Too many claim attempts. Try again later."
  const minutes = Math.ceil(retryAfterSec / 60)
  return `Too many claim attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
}

const NETWORK_FAILURE = "We couldn't reach the network. Check your connection and try again."

/** Complete EVM address; partial or malformed input never reaches the lookup. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

/** Text that can still become an address as the user types; anything else is invalid right away. */
const ADDRESS_PREFIX_RE = /^0(x[0-9a-fA-F]{0,40})?$/

/** How long the check on the Sign button stays visible before the success page takes over. */
const CHECK_BEAT_MS = 900

type Step =
  | { id: "entry" }
  | { id: "signing" }
  | { id: "proving" }
  | { id: "submitting" }
  | { id: "success" }
  | { id: "error"; message?: string; cause?: unknown }
  | { id: "claimed" }

const BUSY_LABEL: Record<"signing" | "proving" | "submitting", string> = {
  signing: "Confirm in your wallet…",
  proving: "Generating proof…",
  submitting: "Submitting…",
}

/**
 * Past zk.money user verification, on the real eligibility stack: the address (pasted, or
 * auto-filled from the WalletConnect session) is checked instantly against the downloaded Merkle
 * tree, entirely client-side; signing produces the witness for an UltraHonk proof generated in a
 * Web Worker and submitted to /api/eligibility/claim. The Sign button carries the whole ride —
 * loading while proving, a check beat on success — then the page navigates to the full-page
 * Verified screen.
 */
export function VerifyFlow() {
  const { closeFlow, leaveSession, markRolesVerified, refreshUser, setScreen } = useApp()
  const invalidateAdmission = useInvalidateAdmission()

  const [step, setStep] = useState<Step>({ id: "entry" })
  const [address, setAddress] = useState("")
  const [lookup, setLookup] = useState<LookupState>({ kind: "idle" })
  const lookupSeq = useRef(0)
  // What to do once the wallet finishes connecting: fill the address field, or continue to sign.
  const pendingRef = useRef<"fill" | "claim" | null>(null)

  const { address: connectedAddress, isConnected } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const { open } = useAppKit()

  // The tree answers every check in this sheet and nothing outside it, and at the real list's size
  // it is megabytes of leaf hashes: it starts on open, so it is ready by the time an address is
  // pasted, and a visitor who never verifies never pays for it.
  useEffect(() => {
    prefetchEligibilityTree()
  }, [])

  // The check beat: the button's indicator turns into a check, holds a moment, then the sheet
  // gives way to the success page.
  useEffect(() => {
    if (step.id !== "success") return
    const timer = setTimeout(() => {
      setScreen("verified")
      closeFlow()
    }, CHECK_BEAT_MS)
    return () => clearTimeout(timer)
  }, [step.id, setScreen, closeFlow])

  // Paste or typing triggers the check automatically, no submit step: text that can no longer
  // become an address is invalid immediately; a complete address is first checked against the
  // claimed addresses this device has seen, then against the eligibility tree. The tree check is
  // local, so the 350ms debounce only smooths typing; bumping the sequence invalidates any
  // in-flight check.
  useEffect(() => {
    if (step.id !== "entry") return
    if (!ADDRESS_RE.test(address)) {
      lookupSeq.current++
      setLookup(
        address && !ADDRESS_PREFIX_RE.test(address) ? { kind: "invalid" } : { kind: "idle" },
      )
      return
    }
    if (isAddressKnownClaimed(address)) {
      lookupSeq.current++
      setLookup({ kind: "claimed" })
      return
    }
    const seq = ++lookupSeq.current
    setLookup({ kind: "loading" })
    const timer = setTimeout(async () => {
      try {
        const roles = await lookupEligibleRoles(address, "past-zk-user")
        if (seq !== lookupSeq.current) return
        setLookup(roles.includes("past-zk-user") ? { kind: "found" } : { kind: "not-found" })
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

  // Connect row: the AppKit (WalletConnect) modal opens only from here; once connected, the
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
      if (mocked === "already-claimed") {
        if (ADDRESS_RE.test(address)) rememberClaimedAddress(address)
        setStep({ id: "claimed" })
        return
      }
      setStep({ id: "error" })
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
      const category = ROLE_CATEGORY["past-zk-user"]
      if (!checker.categoriesFor(signer).includes(category)) {
        setStep({
          id: "error",
          message: "The wallet that signed isn't eligible as a past zk.money user.",
        })
        return
      }

      // The nullifier is signature-derived, so a burned pair is knowable right here: skip the
      // expensive proving for a wallet that already claimed. The signer address is remembered so
      // the input-time check can answer for it from now on.
      if (await isNullifierClaimed(category, eligibilityNullifier(signature))) {
        rememberClaimedAddress(signer)
        setStep({ id: "claimed" })
        return
      }

      setStep({ id: "proving" })
      const result = await generateProof({ signature, category, checker })

      setStep({ id: "submitting" })
      const { awarded } = await submitClaim(result)
      if (awarded) {
        void invalidateAdmission()
        markRolesVerified(["past-zk-user"])
        // A claim can earn the tag; only the session knows, so re-read it for the deposit quote.
        void refreshUser()
        setStep({ id: "success" })
      } else {
        rememberClaimedAddress(signer)
        setStep({ id: "claimed" })
      }
    } catch (err) {
      const offline = err instanceof ProofNetworkError || isNetworkError(err)
      const message =
        err instanceof ClaimRateLimitedError
          ? retryLaterMessage(err.retryAfterSec)
          : offline
          ? NETWORK_FAILURE
          : undefined
      setStep({ id: "error", cause: err, message })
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

  // Back to the entry sheet; the address is now remembered as claimed, so the lookup re-renders
  // the amber verdict and the (X) affordance clears it.
  const dismissClaimed = () => setStep({ id: "entry" })

  if (step.id === "error") {
    const signedOut = step.cause instanceof SignedOutError
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#fe708b" aria-hidden>
            <path d="M12 10.59 6.7 5.3 5.3 6.7l5.3 5.3-5.3 5.3 1.4 1.4 5.3-5.3 5.3 5.3 1.4-1.4-5.3-5.3 5.3-5.3-1.4-1.4-5.3 5.29Z" />
          </svg>
          <h2>Something went wrong</h2>
          <p>
            {step.message ??
              (signedOut
                ? "Your session ended. Sign in again to verify."
                : "We failed to verify the signature. Try again shortly.")}
          </p>
          {signedOut ? (
            <GlassPill onClick={leaveSession}>Sign in again</GlassPill>
          ) : (
            <GlassPill onClick={() => setStep({ id: "entry" })}>Close</GlassPill>
          )}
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

  const busy = step.id === "signing" || step.id === "proving" || step.id === "submitting"
  const showSign = lookup.kind === "found" || busy || step.id === "success"

  return (
    <Modal onClose={step.id === "entry" ? closeFlow : undefined}>
      <PrivacyBanner />
      <div className="lcw-verify">
        <div className="lcw-verify__art">
          <img className="lcw-verify__img lcw-verify__img--zk" src={verifyCoinsZk} alt="" />
        </div>
        <h2 className="lcw-verify__title">Used zk.money before?</h2>
        <p className="lcw-verify__subtext">
          Connect the wallet you used on zk.money. Your tag is free and you&rsquo;re in today.
        </p>
        <button className="lcw-connect" onClick={connectWallet} disabled={busy}>
          <span className="lcw-connect__icon">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="#fff" aria-hidden>
              <path d="M18 7h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h15v4ZM4 9v10h16V9H4Zm0-4v2h12V5H4Zm11 8h3v2h-3v-2Z" />
            </svg>
          </span>
          <span className="lcw-connect__text">
            <b>Connect the wallet you used</b>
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
        {showSign && (
          <div className="lcw-verify__sign">
            <GradientButton onClick={startClaim} disabled={busy || step.id === "success"}>
              {step.id === "success" ? (
                <>
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
                    <path
                      d="M4.5 10.5l3.6 3.6 7.4-8"
                      stroke="#fff"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                  Verified
                </>
              ) : busy ? (
                <>
                  <Spinner size={18} />
                  {BUSY_LABEL[step.id as "signing" | "proving" | "submitting"]}
                </>
              ) : (
                "Sign to verify"
              )}
            </GradientButton>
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
