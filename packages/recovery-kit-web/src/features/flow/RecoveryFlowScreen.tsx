import { useEffect, useMemo, useState } from "react"
import { Callout, ScreenNavBar, Shimmer, Card } from "@obsidion/web-ds"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import type {
  AssetKind,
  FlowPlan,
  ItemLifecycle,
  RecoverableAsset,
  RecoveryAction,
  SubmissionMode,
} from "../../domain"
import { envDisplayName, formatDate } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import type { AppServices } from "../../services/types"
import { KIND_TAB_PATHS } from "../../ui/assetDisplay"
import { EnvironmentChip } from "../../ui/EnvironmentChip"
import { LifecycleBadge } from "../../ui/LifecycleBadge"
import { FlowStepper } from "./FlowStepper"
import { StepPrepare } from "./steps/StepPrepare"
import { StepReview } from "./steps/StepReview"
import { StepSign } from "./steps/StepSign"
import { StepTrack } from "./steps/StepTrack"

function getAsset(services: AppServices, action: RecoveryAction): Promise<RecoverableAsset | null> {
  switch (action.assetKind) {
    case "deposit":
      return services.deposits.get(action.assetId)
    case "withdrawal":
      return services.withdrawals.get(action.assetId)
    case "balance":
      return services.balances.get(action.assetId)
    case "paylink":
      return services.paylinks
        .list()
        .then((all) => all.find((p) => p.id === action.assetId) ?? null)
  }
}

/**
 * The single flow template every recovery action uses: Prepare, Review, Sign, Track. A route
 * (not a modal) so it is deep-linkable and browser back exits cleanly; the environment is pinned
 * in the header for the whole flow.
 */
export function RecoveryFlowScreen() {
  const params = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const services = useServices()

  const kind = params.assetKind as AssetKind
  const assetId = params.assetId ?? ""
  const exit = searchParams.get("exit") ?? undefined
  const action = useMemo<RecoveryAction>(
    () => ({ assetKind: kind, assetId, exit }),
    [kind, assetId, exit],
  )

  const [plan, setPlan] = useState<FlowPlan | null>(null)
  const [initialState, setInitialState] = useState<ItemLifecycle>("found")
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState(1)
  const [mode, setMode] = useState<SubmissionMode | null>(
    searchParams.get("mode") === "relayer" ? "relayer" : null,
  )

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [nextPlan, asset] = await Promise.all([
          services.submission.prepare(action),
          getAsset(services, action),
        ])
        if (!alive) return
        setPlan(nextPlan)
        if (asset && (asset.lifecycle === "submitted" || asset.lifecycle === "confirmed")) {
          setInitialState(asset.lifecycle)
          setStep(4)
        } else if (asset) {
          setInitialState(asset.lifecycle)
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "Could not prepare this recovery")
      }
    })()
    return () => {
      alive = false
    }
  }, [services, action])

  const backToTab = () => navigate(KIND_TAB_PATHS[kind] ?? "/overview")

  if (error) {
    return (
      <div className="rk-flow">
        <ScreenNavBar title="Recovery" leadingIcon="back" onLeading={backToTab} />
        <Callout tone="danger" title="Couldn't start this flow">
          {error}
        </Callout>
      </div>
    )
  }

  if (!plan) {
    return (
      <div className="rk-flow">
        <Shimmer>
          <Card padding={24} style={{ height: 220 }}>
            <span className="zkm-type-body">Preparing…</span>
          </Card>
        </Shimmer>
      </div>
    )
  }

  const env = services.manifest.environment(plan.envId)

  return (
    <div className="rk-flow">
      <ScreenNavBar
        title={plan.title}
        subtitle={env ? `Recovering on ${envDisplayName(env)}` : undefined}
        leadingIcon="back"
        onLeading={() => navigate(-1)}
        titleAlignment="leading"
      />
      {env && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0 12px" }}>
          <EnvironmentChip envId={env.id} />
          <LifecycleBadge
            lifecycle={env.lifecycle}
            detail={env.frozenAt ? formatDate(env.frozenAt) : undefined}
          />
        </div>
      )}
      <FlowStepper step={step} />
      {step === 1 && <StepPrepare plan={plan} onContinue={() => setStep(2)} />}
      {step === 2 && (
        <StepReview plan={plan} mode={mode} onMode={setMode} onContinue={() => setStep(3)} />
      )}
      {step === 3 && <StepSign plan={plan} onSigned={() => setStep(4)} />}
      {step === 4 && (
        <StepTrack
          plan={plan}
          mode={mode ?? "self"}
          initialState={step === 4 && initialState === "submitted" ? "submitted" : "authorized"}
          onDone={backToTab}
        />
      )}
    </div>
  )
}
