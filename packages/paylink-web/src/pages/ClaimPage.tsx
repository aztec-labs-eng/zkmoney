import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useAccount } from "wagmi"
import { Check, Loader2, AlertCircle } from "lucide-react"
import { GoogleLogin, type CredentialResponse } from "@react-oauth/google"
import { formatUnits } from "viem"
import AppShell from "src/components/layout/AppShell"
import TopNav from "src/components/layout/TopNav"
import GradientButton from "src/components/send/GradientButton"
import { GOOGLE_CLIENT_ID } from "src/config/relayer"
import { useClaimPaylink, type ClaimStep } from "src/hooks/useClaimPaylink"
import type { AttestationFile } from "@obsidion/sdk"
import { signInWithTwitter, type TwitterTokens } from "src/lib/twitterAuth"
import { generateTwitterAttestation } from "src/lib/twitterAttestation"

// ── Helpers ───────────────────────────────────────────────────────────────────

type StepStatus = "pending" | "active" | "done" | "error"

function StepIndicator({ status }: { status: StepStatus }) {
  if (status === "done") {
    return (
      <div className="w-6 h-6 rounded-full bg-green-500 flex items-center justify-center shrink-0">
        <Check className="w-4 h-4 text-white" />
      </div>
    )
  }
  if (status === "active") {
    return (
      <div className="w-6 h-6 rounded-full bg-white/20 flex items-center justify-center shrink-0">
        <Loader2 className="w-4 h-4 text-white animate-spin" />
      </div>
    )
  }
  if (status === "error") {
    return (
      <div className="w-6 h-6 rounded-full bg-red-500 flex items-center justify-center shrink-0">
        <AlertCircle className="w-4 h-4 text-white" />
      </div>
    )
  }
  return <div className="w-6 h-6 rounded-full bg-white/10 shrink-0" />
}

function StepRow({
  label,
  status,
  children,
}: {
  label: string
  status: StepStatus
  children?: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-3">
      <StepIndicator status={status} />
      <div className="flex flex-col gap-1 min-w-0">
        <span
          className={`text-sm font-medium ${status === "pending" ? "text-white/40" : "text-white"}`}
        >
          {label}
        </span>
        {children}
      </div>
    </div>
  )
}

function getStepStatus(step: string, currentStep: string, stepOrder: string[]): StepStatus {
  const current = stepOrder.indexOf(currentStep)
  const target = stepOrder.indexOf(step)
  if (target < current) return "done"
  if (target === current) return "active"
  return "pending"
}

// ── ClaimPage ─────────────────────────────────────────────────────────────────

export default function ClaimPage() {
  const [searchParams] = useSearchParams()
  const { address: l1Address, isConnected } = useAccount()
  const { state, parseUrl, nonce, paylinkType, submitEmailClaim, submitTwitterClaim, reset } =
    useClaimPaylink()
  const [jwtCredential, setJwtCredential] = useState<string | null>(null)

  // Twitter-specific state
  const [twitterTokens, setTwitterTokens] = useState<TwitterTokens | null>(null)
  const [attestation, setAttestation] = useState<AttestationFile | null>(null)
  const [twitterLoading, setTwitterLoading] = useState(false)
  const [twitterError, setTwitterError] = useState<string | null>(null)

  const isTwitter = paylinkType === "l1TwitterTLS"

  // Parse the paylink URL on mount
  useEffect(() => {
    if (state.step !== "idle") return
    if (!searchParams.get("d")) return
    parseUrl(window.location.href)
  }, [searchParams, state.step, parseUrl])

  const handleGoogleSuccess = (response: CredentialResponse) => {
    if (response.credential) {
      setJwtCredential(response.credential)
    }
  }

  const handleTwitterSignIn = async () => {
    try {
      setTwitterLoading(true)
      setTwitterError(null)
      const tokens = await signInWithTwitter()
      setTwitterTokens(tokens)

      // Immediately start attestation generation after sign-in
      const att = await generateTwitterAttestation(tokens.accessToken, tokens.accessTokenSecret, tokens.screenName)
      setAttestation(att)
    } catch (err) {
      setTwitterError(err instanceof Error ? JSON.stringify(err, null, 2) : String(err))
      console.error("handleTwitterSignIn error", err)
    } finally {
      setTwitterLoading(false)
    }
  }

  const handleClaim = async () => {
    if (!l1Address) return

    if (isTwitter) {
      if (!attestation) return
      console.log("handletwitter claim")
      await submitTwitterClaim(l1Address, attestation)
    } else {
      if (!jwtCredential) return
      await submitEmailClaim(l1Address, jwtCredential)
    }
  }

  const amountDisplay = state.amount ? formatUnits(BigInt(state.amount), 18) : "0"

  const canClaim =
    isConnected && state.step === "ready" && (isTwitter ? !!attestation : !!jwtCredential)

  const hasGoogleOAuthConfig = GOOGLE_CLIENT_ID.trim().length > 0

  // ── Parsing screen ────────────────────────────────────────────────────────

  if (state.step === "idle" || state.step === "parsing") {
    return (
      <AppShell>
        <TopNav title="Claim Payment" />
        <div className="flex flex-col items-center justify-center flex-1 gap-4 px-6">
          <Loader2 className="w-8 h-8 text-white animate-spin" />
          <p className="text-white/60 text-sm">Decrypting payment link...</p>
        </div>
      </AppShell>
    )
  }

  // ── Error screen ──────────────────────────────────────────────────────────

  if (state.step === "error") {
    return (
      <AppShell>
        <TopNav title="Claim Payment" showBack />
        <div className="flex flex-col gap-6 px-6 pt-6 pb-8 flex-1">
          <div className="flex flex-col gap-4 rounded-card bg-card-bg p-4">
            <StepRow label="Error" status="error">
              <p className="text-xs text-red-400 break-all">{state.error}</p>
            </StepRow>
          </div>
          <div className="mt-auto">
            <GradientButton onClick={reset}>Try Again</GradientButton>
          </div>
        </div>
      </AppShell>
    )
  }

  // ── Done screen ───────────────────────────────────────────────────────────

  if (state.step === "done") {
    return (
      <AppShell>
        <TopNav title="Payment Claimed" />
        <div className="flex flex-col gap-8 items-center px-6 pt-6 pb-8 flex-1">
          <div className="flex flex-col gap-6 items-center w-full">
            <div className="w-16 h-16 rounded-full bg-green-500 flex items-center justify-center">
              <Check className="w-8 h-8 text-white" />
            </div>
            <div className="flex items-end justify-center gap-2.5">
              <span className="font-semibold text-[48px] text-white leading-none">
                +${amountDisplay}
              </span>
              <span className="font-medium text-[14px] text-white tracking-[-0.154px] pb-2">
                USDC
              </span>
            </div>
            <p className="text-white/60 text-sm text-center">
              Funds have been sent to your L1 wallet
            </p>
          </div>

          {state.withdrawResult?.txHash && (
            <div className="flex flex-col gap-2 items-start w-full">
              <p className="text-secondary-text text-[12px] font-medium leading-[1.5] w-full text-center">
                Transaction
              </p>
              <div className="bg-card-bg rounded-card p-3 w-full">
                <p className="text-white/60 text-[11px] font-mono break-all">
                  {state.withdrawResult.txHash}
                </p>
              </div>
            </div>
          )}
        </div>
      </AppShell>
    )
  }

  // ── Ready / Claiming / Withdrawing ────────────────────────────────────────

  const stepOrder: ClaimStep[] = ["ready", "claiming", "withdrawing", "done"]
  const currentStep = state.step

  // Determine verification step status for Twitter flow
  const twitterVerified = !!attestation
  const twitterSignedIn = !!twitterTokens
  const verifyStepStatus: StepStatus = isTwitter
    ? twitterVerified
      ? "done"
      : twitterLoading
      ? "active"
      : isConnected
      ? "active"
      : "pending"
    : jwtCredential
    ? "done"
    : isConnected
    ? "active"
    : "pending"

  return (
    <AppShell>
      <TopNav title="Claim Payment" />
      <div className="flex flex-col gap-6 px-6 pt-6 pb-8 flex-1">
        {/* Amount hero */}
        <div className="flex flex-col items-center gap-2 py-4">
          <p className="text-white/60 text-sm">You've received</p>
          <div className="flex items-end justify-center gap-2.5">
            <span className="font-semibold text-[48px] text-white leading-none">
              ${amountDisplay}
            </span>
            <span className="font-medium text-[14px] text-white tracking-[-0.154px] pb-2">
              USDC
            </span>
          </div>
        </div>

        {/* Steps card */}
        <div className="flex flex-col gap-4 rounded-card bg-card-bg p-4">
          {/* Step 1: Connect wallet */}
          <StepRow label="Connect L1 wallet" status={isConnected ? "done" : "active"}>
            {!isConnected && (
              <p className="text-xs text-white/60 mt-1">Connect your wallet to receive funds</p>
            )}
          </StepRow>

          {/* Step 2: Verification (Google or Twitter) */}
          {isTwitter ? (
            <StepRow
              label={twitterSignedIn ? "Verify with Twitter" : "Sign in with Twitter"}
              status={verifyStepStatus}
            >
              {isConnected && !twitterSignedIn && !twitterLoading && (
                <div className="mt-2">
                  <GradientButton onClick={handleTwitterSignIn}>Sign in with X</GradientButton>
                </div>
              )}
              {twitterLoading && !twitterSignedIn && (
                <p className="text-xs text-white/60 mt-1">Signing in with Twitter...</p>
              )}
              {twitterSignedIn && !attestation && twitterLoading && (
                <p className="text-xs text-white/60 mt-1">
                  Generating proof for @{twitterTokens.screenName}...
                </p>
              )}
              {twitterSignedIn && attestation && (
                <p className="text-xs text-green-400 mt-1">
                  Verified as @{twitterTokens.screenName}
                </p>
              )}
              {twitterError && <p className="text-xs text-red-400 mt-1">{twitterError}</p>}
            </StepRow>
          ) : (
            <StepRow label="Verify with Google" status={verifyStepStatus}>
              {isConnected && !jwtCredential && !hasGoogleOAuthConfig && (
                <p className="text-xs text-red-400 mt-1">
                  Missing VITE_GOOGLE_CLIENT_ID. Add it to paylink-web/.env to enable Google
                  sign-in.
                </p>
              )}
              {isConnected && !jwtCredential && nonce && hasGoogleOAuthConfig && (
                <div className="mt-2">
                  <GoogleLogin
                    onSuccess={handleGoogleSuccess}
                    onError={() => {}}
                    nonce={nonce}
                    useOneTap={true}
                    type="standard"
                    theme="filled_black"
                    size="large"
                    width="280"
                  />
                </div>
              )}
            </StepRow>
          )}

          {/* Step 3: Claiming */}
          <StepRow
            label="Claiming payment on L2"
            status={getStepStatus("claiming", currentStep, stepOrder)}
          />

          {/* Step 4: Withdrawing */}
          <StepRow
            label="Withdrawing to L1"
            status={getStepStatus("withdrawing", currentStep, stepOrder)}
          />
        </div>

        {/* CTA */}
        <div className="mt-auto">
          <GradientButton
            onClick={handleClaim}
            loading={state.step === "claiming" || state.step === "withdrawing"}
            disabled={!canClaim}
          >
            {state.step === "claiming"
              ? "Claiming..."
              : state.step === "withdrawing"
              ? "Withdrawing..."
              : `Claim $${amountDisplay} USDC`}
          </GradientButton>
        </div>
      </div>
    </AppShell>
  )
}
