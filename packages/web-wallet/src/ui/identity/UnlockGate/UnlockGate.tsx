import { leavePage } from "../../../platform/storage/pageExit"
import { useRef, useState, type ReactNode } from "react"
import { Navigate } from "react-router-dom"
import {
  memoryStore,
  NO_SERVICE,
  serviceStatus,
  type Service,
  type ServiceState,
} from "@obsidion/front-core"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { WalletError, isPasskeyRefusal } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import type { ObsidionAccount } from "@obsidion/sdk"
import { useDemoMode } from "../../../dev/demoFlag"
import { useAnalytics } from "../../../lib/analytics"
import {
  PHONE_STEPS_COPY,
  currentMacCopyMayBeWrong,
  inAppBrowserRefusal,
  type PasskeyAttemptHandle,
  type SignInKeyChoice,
  signInKeyChoices,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { mismatchVerdictOf, observedOf } from "../../../platform/auth/WebAlphaAuthService"
import { hasRecordFor, walletKeysFor } from "../../../platform/auth/WebPasskeyIdentityMap"
import { useAsyncAction } from "../../parts/hooks"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { openScreenAttempt } from "@obsidion/wallet-features/flows/identity/screenAttempt"
import { BootSplash } from "../../shell/PxeBoot/PxeBoot"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/identity/UnlockGate/UnlockGate.copy"
import { PasskeyRefusal, isPasskeyNotOffered, type RouteRefusal } from "../PasskeyRefusal"
import { KeyCards } from "../KeyCards"
import { signOut } from "@obsidion/wallet-features/flows/identity/signOut"
import { useSession } from "../../../session/session"

type OtherKey = { label: string; credentialId?: string }

function sessionKeys(
  map: string | null,
  rpId: string,
  credentialId: string,
  failed = credentialId,
): { cards?: SignInKeyChoice[]; others: OtherKey[] } {
  const keys = walletKeysFor(map, rpId, credentialId) ?? []
  if (keys.length < 2) return { others: [] }
  const recorded = keys.flatMap((k) => (k.record ? [k.record] : []))
  if (recorded.length < keys.length) {
    const ownBackup = recorded.find((r) => r.credentialId === credentialId)?.backup
    const label =
      keys.length > 2
        ? copy.otherKey.another
        : ownBackup
        ? copy.otherKey.signUp
        : copy.otherKey.backup
    return { others: [{ label }] }
  }
  const cards = (
    signInKeyChoices(recorded.map((key) => ({ ...key, usedAt: undefined }))) ?? []
  ).map((c) => (c.credentialId === credentialId ? { ...c, lastUsed: true as const } : c))
  const others = cards
    .filter((c) => c.credentialId !== failed)
    .map((c) => ({
      label: fmt(copy.otherKey.card, {
        label: `${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}`,
      }),
      credentialId: c.credentialId,
    }))
  return { cards, others }
}

function UnlockChoice({
  cards,
  busy,
  onKey,
  onUnlock,
  onDifferentPasskey,
  exits,
}: {
  cards?: SignInKeyChoice[]
  busy: boolean
  onKey: (credentialId: string) => void
  onUnlock: () => void
  onDifferentPasskey: () => void
  exits: ReactNode
}) {
  if (!cards) {
    return (
      <>
        <div style={{ marginTop: 24 }}>
          <PrimaryGradientButton title={copy.unlock} isLoading={busy} onClick={onUnlock} />
        </div>
        <div style={{ marginTop: 12 }}>{exits}</div>
      </>
    )
  }
  return (
    <>
      <div style={{ marginTop: 24 }}>
        <KeyCards
          caption={copy.keysCaption}
          verb={copy.keysVerb}
          choices={cards}
          disabled={busy}
          onChoose={onKey}
          testId="unlock-keys"
        />
      </div>
      <p className="ww-invite-modal-foot">
        {copy.notYours}{" "}
        <TextLink
          testId="unlock-choose-passkey"
          disabled={busy}
          onClick={onDifferentPasskey}
          inline
        >
          {copy.differentPasskey}
        </TextLink>
      </p>
    </>
  )
}

const NO_RECORD = memoryStore({ value: undefined, loaded: true }).readonly
const existence = (stored: { value: unknown; loaded: boolean }) =>
  stored.loaded ? stored.value !== undefined : undefined
const failure = (state: ServiceState<unknown>) =>
  state.status === "failed" ? state.error : undefined

function retryUnlock(account: Service<ObsidionAccount> | null): Promise<void> {
  if (!account) return Promise.resolve()
  return new Promise((resolve) => {
    const off = account.subscribe(() => {
      if (account.get().status === "pending") return
      off()
      resolve()
    })
    account.retry()
  })
}

export function UnlockGate({ children }: { children: ReactNode }) {
  const demoMode = useDemoMode()
  const analytics = useAnalytics()
  const session = useSession()
  const { credentialId, passkeyMap } = useStore(session.device)
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  const accountFailure = useStore(session.account ?? NO_SERVICE, failure)
  const unlockError =
    accountFailure === undefined
      ? undefined
      : accountFailure instanceof Error
      ? errorMessage(accountFailure)
      : copy.unlockFailed
  const accountExists = useStore(session.accountRecord?.view ?? NO_RECORD, existence)
  const walletReady = useStore(session.wallet, serviceStatus) === "ready"
  const { busy, run } = useAsyncAction()
  const [refusal, setRefusal] = useState<RouteRefusal & { asked?: string }>()
  const [toEnter, setToEnter] = useState(false)
  const [installFailed, setInstallFailed] = useState(false)
  const attemptRef = useRef<PasskeyAttemptHandle | undefined>(undefined)
  const attempt = useScreenFlow({ attempt: attemptRef }, (latest) => openScreenAttempt(latest))
  const phoneRef = useRef(false)

  if (unlocked || demoMode.active()) return <>{children}</>
  if (accountExists === false || toEnter) return <Navigate to="/enter" replace />
  if (
    accountExists &&
    (!credentialId || !hasRecordFor(passkeyMap, session.page.config.rpId, credentialId))
  ) {
    return <Navigate to="/enter" replace />
  }
  if (!unlockError || !walletReady) return <BootSplash inShell />

  const unlock = (phone = false, key?: string) => {
    const cameFrom = phone ? refusal : undefined
    phoneRef.current = phone
    setRefusal(undefined)
    const refuse = (card: RouteRefusal) => setRefusal({ ...card, ...(key ? { asked: key } : {}) })
    setInstallFailed(false)
    const signal = attempt.begin()
    attemptRef.current?.superseded()
    const tracked = analytics.passkeys.tracker.begin({ ceremony: "unlock", flow: "unlock" })
    attemptRef.current = tracked
    void run(async () => {
      try {
        await tracked.run((own) =>
          session.auth.unlock(
            async (msk, passkeys) => {
              const wallet = await session.wallet.ready(signal)
              return (await wallet.deriveAccountAddress(msk, passkeys)).toString()
            },
            {
              signal,
              own,
              ...(phone ? { phone } : {}),
              ...(key ? { credentialId: key } : {}),
            },
          ),
        )
      } catch (e) {
        if (signal.aborted) return
        if (isPasskeyNotOffered(e)) {
          if (cameFrom) setRefusal(cameFrom)
          return
        }
        if (e instanceof WalletError && e.code === "account.noPasskeySession") {
          setToEnter(true)
          return
        }
        if (e instanceof WalletError && e.code === "account.sessionChanged") return
        const verdict = mismatchVerdictOf(e)
        if (verdict) {
          actionFailed(analytics.fireEvent, "identity:unlock", e)
          const mac = currentMacCopyMayBeWrong(observedOf(e))
          refuse({
            code: "passkey.storedAddressMismatch",
            data: { verdict },
            ...(mac ? { macUpdate: true } : {}),
            ...(mac && verdict === "wrong-key" ? { macPhone: true } : {}),
            cause: e,
          })
          return
        }
        if (
          e instanceof WalletError &&
          (isPasskeyRefusal(e.code) || e.code === "passkey.envelopeUnopened")
        ) {
          actionFailed(analytics.fireEvent, "identity:unlock", e)
          refuse({ code: e.code, data: e.data, cause: e })
          return
        }
        const unusable = inAppBrowserRefusal(e)
        if (unusable) {
          actionFailed(analytics.fireEvent, "identity:unlock", e)
          refuse({ ...unusable, cause: e })
          return
        }
        throw e
      }
      if (signal.aborted) return
      await retryUnlock(session.account)
      setInstallFailed(true)
    }, "identity:unlock")
  }

  const chooseAnotherPasskey = (avoid?: string) => {
    attempt.abort()
    attemptRef.current?.userCancelled()
    void run(async () => {
      await signOut(session.page)
      await leavePage(
        avoid ? `/enter?choose=1&avoid=${encodeURIComponent(avoid)}` : "/enter?choose=1",
      )
    }, "identity:choose-passkey")
  }

  const pickKey = () => {
    attempt.abort()
    attemptRef.current?.userCancelled()
    void run(async () => {
      await signOut(session.page)
      await leavePage(`/enter?pick=${encodeURIComponent(credentialId!)}`)
    }, "identity:choose-passkey")
  }

  const failed = refusal?.asked ?? credentialId ?? undefined
  const avoid = refusal?.macPhone ? failed : undefined
  const { cards, others } = credentialId
    ? sessionKeys(passkeyMap, session.page.config.rpId, credentialId, failed)
    : { cards: undefined, others: [] }
  const exits = (
    <>
      {others.map((other) => (
        <button
          key={other.credentialId ?? "pick"}
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="unlock-other-key"
          disabled={busy}
          onClick={() => (other.credentialId ? unlock(false, other.credentialId) : pickKey())}
        >
          {other.label}
        </button>
      ))}
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="unlock-choose-passkey"
        disabled={busy}
        onClick={() => chooseAnotherPasskey(avoid)}
      >
        {copy.differentPasskey}
      </button>
    </>
  )

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        width: "100%",
        maxWidth: 430,
        margin: "0 auto",
      }}
    >
      {refusal ? (
        <PasskeyRefusal
          error={refusal}
          onRetry={() => unlock(phoneRef.current, refusal.asked)}
          busy={busy}
          primary={
            refusal.macPhone
              ? {
                  title: PHONE_STEPS_COPY.noPhone.back,
                  onClick: () => unlock(true, refusal.asked),
                  testId: "unlock-phone",
                }
              : "code" in refusal && refusal.data?.verdict === "wrong-key"
              ? {
                  title: copy.showPasskeys,
                  onClick: () => chooseAnotherPasskey(failed),
                  testId: "unlock-show-passkeys",
                }
              : undefined
          }
          exits={exits}
          escapePath="/enter"
          reportContext="identity:unlock"
          testId="unlock-refused"
          retryTestId="unlock-retry"
        />
      ) : (
        <div style={{ textAlign: "center", padding: "48px 0 16px" }}>
          <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
            {copy.title}
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
            {copy.body}
          </p>
          {installFailed && (
            <p
              role="alert"
              data-testid="unlock-install-failed"
              style={{
                color: "var(--accent-gold)",
                fontSize: 13,
                lineHeight: 1.45,
                margin: "16px 0 0",
                overflowWrap: "anywhere",
              }}
            >
              {fmt(copy.installFailed, { error: unlockError ?? "" })}
            </p>
          )}
          <UnlockChoice
            cards={cards}
            busy={busy}
            onKey={(key) => unlock(false, key)}
            onUnlock={() => unlock()}
            onDifferentPasskey={() => chooseAnotherPasskey(avoid)}
            exits={exits}
          />
        </div>
      )}
    </div>
  )
}
