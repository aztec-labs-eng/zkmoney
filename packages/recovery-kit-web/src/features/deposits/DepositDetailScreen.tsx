import { useEffect, useState } from "react"
import {
  Callout,
  Card,
  ChoiceCardGroup,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  Shimmer,
  EmptyState,
} from "@obsidion/web-ds"
import { useNavigate, useParams } from "react-router-dom"
import type { DepositAsset, DepositStuckState } from "../../domain"
import { STUCK_STATE_LABELS, exitLabel } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { DeadEnd } from "../../ui/DeadEnd"
import { EnvironmentChip } from "../../ui/EnvironmentChip"
import { ExpertRow } from "../../ui/ExpertRow"
import { LifecyclePill } from "../../ui/LifecyclePill"
import { assetTitle } from "../../ui/assetDisplay"

const DETAIL_COPY: Record<DepositStuckState, string> = {
  "sipa-approved":
    "The money reached your deposit address on L1 but was never swept into the network. It is still fully yours: take it back to L1, or send it forward.",
  "escrow-message-pending":
    "The deposit made it into the portal escrow, but its message hasn't been processed on L2 yet. It can be claimed forward, or topped up if it is under the fee.",
  "absorbed-unclaimed":
    "The network absorbed this deposit, but the notes were never claimed into your wallet. One claim finishes the journey.",
  "frozen-in-escrow":
    "The portal froze while this deposit was in escrow. The freeze checkpoint guarantees a refund path settled purely on L1.",
  "wrong-chain":
    "This deposit sits on a chain where the registry has no deployment, so no self-service recovery exists yet.",
}

const EXIT_DESCRIPTIONS: Record<string, string> = {
  "sipa-recover": "Pure L1: the full amount returns to your L1 wallet even if L2 is down.",
  "sweep": "Continue into zk.money as originally intended.",
  "claim": "Mint the notes on L2 and finish the deposit.",
  "top-up-and-sweep": "The balance is under the sweep fee. Top it up, then sweep it forward.",
  "refund-bundle": "Prove in your browser, add the TEE co-signature, settle on L1.",
}

const PIPELINE = [
  "Sent to your deposit address",
  "Portal escrow",
  "Absorbed on L2",
  "Notes in your wallet",
]

function pipelineIndex(state: DepositStuckState): number {
  switch (state) {
    case "sipa-approved":
    case "wrong-chain":
      return 0
    case "escrow-message-pending":
    case "frozen-in-escrow":
      return 1
    case "absorbed-unclaimed":
      return 2
  }
}

/** Per-deposit detail: where it is in the pipeline, why it's stuck, and the ways out. */
export function DepositDetailScreen() {
  const { id = "" } = useParams()
  const { deposits, manifest } = useServices()
  const { expertMode } = usePrefs()
  const navigate = useNavigate()
  const [deposit, setDeposit] = useState<DepositAsset | null | undefined>(undefined)
  const [choice, setChoice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void deposits.get(id).then((d) => {
      if (!alive) return
      setDeposit(d)
      setChoice(d?.exits[0]?.method ?? null)
    })
    return () => {
      alive = false
    }
  }, [deposits, id])

  if (deposit === undefined) {
    return (
      <Shimmer>
        <Card padding={24} style={{ height: 200 }}>
          <span className="zkm-type-body">Loading deposit…</span>
        </Card>
      </Shimmer>
    )
  }
  if (deposit === null) {
    return <EmptyState title="Deposit not found" body="It may have been recovered already." />
  }

  const env = manifest.environment(deposit.envId)
  const stageIndex = pipelineIndex(deposit.stuckState)

  return (
    <div className="rk-flow">
      <ScreenNavBar
        title={assetTitle(deposit)}
        subtitle={STUCK_STATE_LABELS[deposit.stuckState]}
        leadingIcon="back"
        onLeading={() => navigate("/deposits")}
        titleAlignment="leading"
      />
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0 16px" }}>
        <EnvironmentChip envId={deposit.envId} />
        <LifecyclePill state={deposit.lifecycle} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Callout
          tone={deposit.stuckState === "wrong-chain" ? "warning" : "info"}
          title="What happened"
        >
          {DETAIL_COPY[deposit.stuckState]}
        </Callout>
        <GlassRowCard rowSpacing={12}>
          {PIPELINE.map((stage, i) => (
            <div
              key={stage}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                opacity: i <= stageIndex ? 1 : 0.45,
              }}
            >
              <Icon
                name={i < stageIndex ? "check-circle" : i === stageIndex ? "hourglass" : "minus"}
                size={16}
                color={
                  i < stageIndex
                    ? "var(--accent-green)"
                    : i === stageIndex
                    ? "var(--accent-amber)"
                    : "var(--text-secondary)"
                }
              />
              <span className="zkm-type-body">{stage}</span>
              {i === stageIndex && (
                <span className="zkm-type-caption" style={{ color: "var(--accent-amber)" }}>
                  stuck here
                </span>
              )}
            </div>
          ))}
        </GlassRowCard>
        {expertMode && (
          <GlassRowCard rowSpacing={8}>
            <ExpertRow label="Deposit id" value={deposit.id} />
            {env && <ExpertRow label="Portal" value={`${env.portalName} ${env.portalAddress}`} />}
            {env && <ExpertRow label="L2 token" value={env.l2Token.address} />}
          </GlassRowCard>
        )}
        {deposit.exits.length === 0 ? (
          <DeadEnd
            title="No self-service recovery here yet"
            context={{
              kind: "deposit",
              id: deposit.id,
              stuckState: deposit.stuckState,
              chainId: deposit.wrongChainId,
            }}
          >
            This deposit lives on chain {deposit.wrongChainId}, where the registry has no
            deployment. Recovering it needs a registry deployment on that chain; export the
            diagnostic bundle and raise it with support instead of guessing.
          </DeadEnd>
        ) : (
          <>
            <span className="zkm-type-card-title">Ways out</span>
            <ChoiceCardGroup
              value={choice}
              onChange={setChoice}
              options={deposit.exits.map((exit) => ({
                value: exit.method,
                title: exitLabel(exit),
                description: EXIT_DESCRIPTIONS[exit.method],
                icon:
                  exit.kind === "back-to-l1" ? "receive" : exit.kind === "refund" ? "bank" : "send",
              }))}
            />
            <PrimaryGradientButton
              title="Start recovery"
              isDisabled={!choice}
              onClick={() => navigate(`/flow/deposit/${deposit.id}?exit=${choice}`)}
            />
          </>
        )}
      </div>
    </div>
  )
}
