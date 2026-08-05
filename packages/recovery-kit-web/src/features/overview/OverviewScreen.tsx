import { useState } from "react"
import { EmptyState, GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import type { ScanProgress, ScanResult } from "../../domain"
import { envDisplayName } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { EnvHeaderCard } from "../../ui/EnvHeaderCard"
import { ScanPanel } from "./ScanPanel"
import { WhatWentWrongWizard } from "./WhatWentWrongWizard"

/** Default landing tab: the discovery engine. Results group by environment, never by mode. */
export function OverviewScreen() {
  const { scan, manifest } = useServices()
  const [result, setResult] = useState<ScanResult | null>(() => scan.lastResult())
  const [scanning, setScanning] = useState(false)
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)

  const runScan = async (deep: boolean) => {
    setScanning(true)
    setProgress(null)
    try {
      setResult(await scan.scan({ deep, onProgress: setProgress }))
    } finally {
      setScanning(false)
    }
  }

  const emptyEnvNames = (result?.emptyEnvIds ?? [])
    .map((id) => {
      const env = manifest.environment(id)
      return env ? envDisplayName(env) : id
    })
    .join(", ")

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Overview
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Everything you can recover, across every network version
          </span>
        </div>
        <PrimaryGradientButton
          title="What went wrong?"
          buttonStyle="dark"
          onClick={() => setWizardOpen(true)}
          style={{ width: "auto", minWidth: 190, paddingLeft: 28, paddingRight: 28 }}
        />
      </div>

      <ScanPanel
        scanning={scanning}
        progress={progress}
        hasResult={result != null}
        onScan={runScan}
      />

      {result && !scanning && (
        <>
          {result.summaries.map((summary) => {
            const env = manifest.environment(summary.envId)
            return env ? <EnvHeaderCard key={summary.envId} env={env} summary={summary} /> : null
          })}
          {result.emptyEnvIds.length > 0 && (
            <EmptyState compact title={`Nothing found on ${emptyEnvNames}`} />
          )}
        </>
      )}

      <WhatWentWrongWizard open={wizardOpen} onClose={() => setWizardOpen(false)} />
    </div>
  )
}
