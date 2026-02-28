import { Check, Loader2, AlertCircle } from "lucide-react"
import type { PaylinkState } from "src/hooks/useCreatePaylink"
import GradientButton from "./GradientButton"
import { formatUnits } from "viem"
import { L1_TOKEN_ADDRESS } from "src/config/relayer"

interface PaymentProgressProps {
  state: PaylinkState
  onSendTokens: () => void
  sendingTokens: boolean
  onReset: () => void
}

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

function StepRow({ label, status, children }: { label: string; status: StepStatus; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <StepIndicator status={status} />
      <div className="flex flex-col gap-1 min-w-0">
        <span className={`text-sm font-medium ${status === "pending" ? "text-white/40" : "text-white"}`}>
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

export default function PaymentProgress({ state, onSendTokens, sendingTokens, onReset }: PaymentProgressProps) {
  const stepOrder = ["setting-up", "awaiting-transfer", "sweeping", "done"]
  const currentStep = state.step === "error" ? "error" : state.step

  const amountDisplay = state.amountRaw ? formatUnits(state.amountRaw, 18) : "0"

  if (state.step === "error") {
    return (
      <div className="flex flex-col gap-6 px-6 pt-6 pb-8 flex-1">
        <div className="flex flex-col gap-4 rounded-card bg-card-bg p-4">
          <StepRow label="Error" status="error">
            <p className="text-xs text-red-400 break-all">{state.error}</p>
          </StepRow>
        </div>
        <div className="mt-auto">
          <GradientButton onClick={onReset}>Try Again</GradientButton>
        </div>
      </div>
    )
  }

  if (state.step === "done") {
    return (
      <div className="flex flex-col gap-6 px-6 pt-6 pb-8 flex-1">
        <div className="flex flex-col gap-4 rounded-card bg-card-bg p-4">
          <StepRow label="Setting up deposit" status="done" />
          <StepRow label={`Send ${amountDisplay} tokens`} status="done" />
          <StepRow label="Bridging to L2" status="done" />
          <StepRow label="Payment link created!" status="done">
            {state.sweepResult && (
              <p className="text-xs text-white/60 break-all">
                Sweep TX: {state.sweepResult.sweepTxHash}
              </p>
            )}
          </StepRow>
        </div>
        <div className="mt-auto">
          <GradientButton onClick={onReset}>Create Another</GradientButton>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 px-6 pt-6 pb-8 flex-1">
      <div className="flex flex-col gap-4 rounded-card bg-card-bg p-4">
        <StepRow
          label="Setting up deposit"
          status={getStepStatus("setting-up", currentStep, stepOrder)}
        />
        <StepRow
          label={`Send ${amountDisplay} tokens`}
          status={getStepStatus("awaiting-transfer", currentStep, stepOrder)}
        >
          {state.step === "awaiting-transfer" && state.depositEOA && (
            <div className="flex flex-col gap-2 mt-1">
              <p className="text-xs text-white/60">
                Token: <span className="font-mono">{L1_TOKEN_ADDRESS}</span>
              </p>
              <p className="text-xs text-white/60">
                To: <span className="font-mono break-all">{state.depositEOA}</span>
              </p>
              <GradientButton onClick={onSendTokens} loading={sendingTokens} disabled={sendingTokens}>
                {sendingTokens ? "Sending..." : "Send Tokens"}
              </GradientButton>
            </div>
          )}
        </StepRow>
        <StepRow
          label="Bridging to L2"
          status={getStepStatus("sweeping", currentStep, stepOrder)}
        />
      </div>
    </div>
  )
}
