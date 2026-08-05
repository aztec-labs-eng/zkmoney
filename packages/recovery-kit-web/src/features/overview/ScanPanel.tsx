import { Card, PrimaryGradientButton, ProgressBar } from "@obsidion/web-ds"
import type { ScanProgress } from "../../domain"
import { envDisplayName } from "../../domain"
import { useServices } from "../../services/ServicesContext"

const PHASE_LABELS = { deriving: "deriving addresses", querying: "querying", done: "done" } as const

/** The primary discovery entry: one button, honest progress, deep scan as a labeled opt-in. */
export function ScanPanel({
  scanning,
  progress,
  hasResult,
  onScan,
}: {
  scanning: boolean
  progress: ScanProgress | null
  hasResult: boolean
  onScan: (deep: boolean) => void
}) {
  const { manifest } = useServices()
  const env = progress ? manifest.environment(progress.envId) : undefined

  if (scanning) {
    return (
      <Card padding={20}>
        <ProgressBar
          value={progress?.fraction ?? 0}
          label="Scanning your accounts"
          sublabel={
            progress && env
              ? `${envDisplayName(env)} · ${PHASE_LABELS[progress.phase]}…`
              : undefined
          }
        />
      </Card>
    )
  }

  if (hasResult) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <PrimaryGradientButton
          title="Rescan"
          buttonStyle="dark"
          onClick={() => onScan(false)}
          style={{ width: "auto", minWidth: 160 }}
        />
        <button type="button" className="zkm-btn-reset rk-linkbtn" onClick={() => onScan(true)}>
          Run a deep scan (brute-force finder, slower)
        </button>
      </div>
    )
  }

  return (
    <Card padding={24}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <span className="zkm-type-section">Scan for everything you can recover</span>
        <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: 0 }}>
          One read-only pass over every environment your account exists on: deposits that never
          arrived, balances, unfinished withdrawals and paylinks. No proving, nothing is submitted.
        </p>
        <PrimaryGradientButton title="Scan my accounts" onClick={() => onScan(false)} />
        <button type="button" className="zkm-btn-reset rk-linkbtn" onClick={() => onScan(true)}>
          Deep scan instead: brute-force finder for deposits whose location is unknown
        </button>
      </div>
    </Card>
  )
}
