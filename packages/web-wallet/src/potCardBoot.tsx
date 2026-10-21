import { useEffect, useState } from "react"
import bakedProfile from "virtual:baked-config-profile"
import { decodePaylinkInline, type PaylinkParams } from "@obsidion/sdk"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { resolveBootConfig } from "./config/env"
import { profileFetch } from "./config/profilePrefetch"
import { PotCardView } from "./features/paylink/PotCardView"
import { usePotCard } from "./features/paylink/potCard"

import "../../design-system/src/styles/styles.css"
import "./ui/shell.css"

const started = performance.now()

function readParams(fragment: string): PaylinkParams | undefined {
  try {
    const params = decodePaylinkInline(fragment)
    return params.paylinkType === "paylinkSplit" && params.potOpen ? params : undefined
  } catch {
    return undefined
  }
}

/** Opens the full pot page in a new tab; a blocked popup falls back to a `target=_blank` link. */
export function chipIn(url: string) {
  const opened = window.open(url, "_blank")
  if (opened) {
    opened.opener = null
    return
  }
  const link = document.createElement("a")
  link.href = url
  link.target = "_blank"
  link.rel = "noopener"
  link.click()
}

function PotCard({ fragment, params }: { fragment: string; params: PaylinkParams }) {
  // A DAI pot's total lives in notes only a PXE reads, so the card shows it in the app instead.
  const { numbers, error } = usePotCard(params.potArrivalPortal ? params : undefined)
  const [firstMs, setFirstMs] = useState<number>()
  useEffect(() => {
    if (!numbers || firstMs !== undefined) return
    const ms = Math.round(performance.now() - started)
    setFirstMs(ms)
    console.info(`[pot-card] first amount after ${ms} ms`)
  }, [numbers, firstMs])
  const url = `${location.origin}/link#${fragment}`
  return (
    <div className="ww-pot-card-frame" data-first-amount-ms={firstMs}>
      <PotCardView
        params={params}
        numbers={numbers}
        error={error}
        compact
        {...(!params.potArrivalPortal && { unread: "Open to see" })}
      >
        <div className="ww-pot-card-frame__cta">
          <PrimaryGradientButton title="Chip in" onClick={() => chipIn(url)} />
        </div>
        <span className="ww-pot-hint" style={{ textAlign: "center" }}>
          Private pot on zk.money
        </span>
      </PotCardView>
    </div>
  )
}

/** The card's own boot: the config profile only. No wallet database, PXE or passkey. */
export default function PotCardBoot() {
  const fragment = location.hash.replace(/^#/, "")
  const [params] = useState(() => readParams(fragment))
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState<string>()
  useEffect(() => {
    resolveBootConfig({ bakedProfile, fetchImpl: profileFetch }).then(
      () => setReady(true),
      (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)),
    )
  }, [])
  if (!params) {
    return (
      <div className="ww-pot-card-frame">
        <span className="ww-pot-hint">This pot link couldn't be read.</span>
      </div>
    )
  }
  if (failed) {
    return (
      <div className="ww-pot-card-frame">
        <span className="ww-pot-hint">Couldn't load this pot: {failed}</span>
      </div>
    )
  }
  return ready ? <PotCard fragment={fragment} params={params} /> : null
}
