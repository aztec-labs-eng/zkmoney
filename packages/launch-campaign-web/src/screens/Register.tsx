import { useState } from "react"
import { GlassPill, GradientButton } from "../components/Chrome"
import { Modal, Spinner } from "../components/Modal"
import { reserveName, type ReserveOutcome } from "../registration/campaignAccount"
import { walletHandoffUrl } from "../registration/handoff"
import { fetchSessionUser } from "../auth"
import { tagForHandle, type WaitlistUser } from "../mocks"
import { useApp } from "../state/app"
import { useQueuePosition } from "../state/useQueuePosition"

const ENS_DOMAIN = import.meta.env.VITE_ENS_DOMAIN || "oxidestaging.eth"

/** Bare tag rules: lowercase letters, digits, single internal hyphens, 3-30 chars. Mirrors the
 * ENS label shape the wire nameHash commits to (registration-fee.md). */
const HANDLE_RE = /^[a-z0-9]([a-z0-9-]{1,28}[a-z0-9])?$/

type Step =
  | { id: "pick" }
  | { id: "busy"; label: string }
  | { id: "reserved"; handle: string; free: boolean }
  | { id: "taken"; handle: string }
  | { id: "blocked"; handle: string }
  | { id: "retry"; handle: string }
  | { id: "error"; message?: string }

function normalizeHandle(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, "")
}

/**
 * Pick a name, reserve it through the claim server, and hand off to the wallet
 * (registration-fee.md Campaign). Reserving creates the campaign account (a passkey-backed
 * identity, replacing X sign-in) on the same click — see src/registration/campaignAccount.ts.
 */
export function Register({ onClose }: { onClose: () => void }) {
  const { join } = useApp()
  const [handle, setHandle] = useState("")
  const [step, setStep] = useState<Step>({ id: "pick" })
  const position = useQueuePosition()

  const validFormat = HANDLE_RE.test(handle)

  const continueToQueue = async (finalHandle: string) => {
    // The reserve flow set the handle server-side (update-user); pull the session so the queue
    // screens key off the real one, not a mock.
    const user: WaitlistUser = (await fetchSessionUser().catch(() => null)) ?? {
      handle: finalHandle,
      tag: tagForHandle(finalHandle),
      avatarUrl: new URL("../assets/avatar-goose.png", import.meta.url).href,
      inviteCountGeneral: 0,
      inviteCountShareOnX: 0,
    }
    join(user)
  }

  const submit = async () => {
    if (!validFormat) return
    const normalized = normalizeHandle(handle)
    setStep({ id: "busy", label: "Setting up your account…" })
    try {
      const outcome: ReserveOutcome = await reserveName(normalized, ENS_DOMAIN)
      if (outcome.kind === "reserved") {
        setStep({ id: "busy", label: `Reserving @${normalized}…` })
        const res = await fetch("/api/auth/update-user", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ handle: normalized }),
        })
        if (!res.ok) throw new Error("could not save the name")
        setStep({ id: "reserved", handle: normalized, free: Boolean(outcome.claim.waiver) })
      } else if (outcome.kind === "taken") {
        setStep({ id: "taken", handle: normalized })
      } else if (outcome.kind === "blocked") {
        setStep({ id: "blocked", handle: normalized })
      } else {
        setStep({ id: "retry", handle: normalized })
      }
    } catch (err) {
      setStep({ id: "error", message: err instanceof Error ? err.message : undefined })
    }
  }

  const openWallet = (finalHandle: string) => {
    window.open(walletHandoffUrl(finalHandle), "_blank", "noopener")
  }

  if (step.id === "busy") {
    return (
      <Modal>
        <div className="lcw-signing">
          <Spinner />
          <p>{step.label}</p>
        </div>
      </Modal>
    )
  }

  if (step.id === "reserved") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#56e79d" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm4.7 6.7-6 6-2.4-2.4-1.4 1.4 3.8 3.8 7.4-7.4-1.4-1.4Z" />
          </svg>
          {step.free && <p className="lcw-result__caption">ONE OF THE FIRST 500 &mdash; FREE</p>}
          <h2>@{step.handle} is yours</h2>
          <p>
            {position !== null
              ? `You're #${position.toLocaleString("en-US")} in line. `
              : ""}
            Finish in the wallet to deposit and lock it in.
          </p>
          <GradientButton onClick={() => openWallet(step.handle)}>Continue in the wallet</GradientButton>
          <button
            className="lcw-textlink"
            onClick={() => void continueToQueue(step.handle)}
            style={{ marginTop: 4 }}
          >
            I&rsquo;ll do this later
          </button>
        </div>
      </Modal>
    )
  }

  if (step.id === "taken" || step.id === "blocked") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#eed04e" aria-hidden>
            <path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm-1 8v7h2v-7h-2Zm0-3v2h2V7h-2Z" />
          </svg>
          <h2>
            {step.id === "taken" ? `@${step.handle} is already reserved` : `@${step.handle} isn't available`}
          </h2>
          <p>Try a different name.</p>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Try another name</GlassPill>
        </div>
      </Modal>
    )
  }

  if (step.id === "retry") {
    return (
      <Modal className="lcw-sheet--result">
        <div className="lcw-result">
          <Spinner size={32} />
          <h2>Give it a moment</h2>
          <p>Reserving @{step.handle} is taking longer than usual. Try again shortly.</p>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Back</GlassPill>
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
          <p>{step.message ?? "Couldn't reserve that name. Try again."}</p>
          <GlassPill onClick={() => setStep({ id: "pick" })}>Try again</GlassPill>
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={onClose}>
      <div className="lcw-verify">
        <h2 className="lcw-verify__title">Pick your name</h2>
        <p className="lcw-verify__subtext">This becomes your payment tag. Share it with anyone.</p>
        <div className="lcw-field">
          <p className="lcw-field__label">Your name</p>
          <div className={"lcw-field__input" + (handle && !validFormat ? " lcw-field__input--error" : "")}>
            <span className="lcw-register__at">@</span>
            <input
              className="lcw-field__raw"
              placeholder="yourname"
              value={handle}
              autoFocus
              onChange={(e) => setHandle(e.target.value.toLowerCase())}
              spellCheck={false}
              maxLength={30}
            />
          </div>
          {handle && !validFormat && (
            <p className="lcw-field__error">
              Lowercase letters and numbers, 3-30 characters, no leading or trailing hyphen.
            </p>
          )}
        </div>
        <div className="lcw-verify__sign">
          <GradientButton onClick={() => void submit()} disabled={!validFormat}>
            Continue
          </GradientButton>
        </div>
      </div>
    </Modal>
  )
}
