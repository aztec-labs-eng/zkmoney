import { bestEffort } from "@zkmoney/core/errors"
import { PrimaryGradientButton } from "@zkmoney/design-system"
import type { QueryEntry } from "@zkmoney/front-core"
import { useStore } from "@zkmoney/front-core/react"
import { ActiveTabGate } from "./ActiveTabGate/ActiveTabGate"
import type { PageBoot } from "./app/sessionDeps"
import { errorMessage } from "./errors/catalog"
import { fmtNodes } from "./lib/fmt"
import { getDesktopSettingsPath } from "./platform/desktopBridge"
import { BOOT_ERROR_LAYOUT } from "./ui/shell/BootErrorScreen"
import { PreBootLayer } from "./ui/shell/PreBootLayer"
import { BootSplash } from "./ui/shell/PxeBoot/PxeBoot"
import { PreviewDraftRecovery } from "./dev/PreviewDraftRecovery"
import { CurrentSessionContext } from "./session/currentSession"
import copy from "./BootGate.copy"

/** The page's configuration, read once the gate subscribes. */
export function BootGate({ boot: read }: { boot: QueryEntry<PageBoot> }) {
  const state = useStore(read)
  const boot = state.status === "ready" ? state.value : undefined
  const retry = () => void bestEffort("unknown", read.read())

  if (state.status === "failed") {
    const settingsPath = getDesktopSettingsPath()
    return (
      <div role="alert" style={BOOT_ERROR_LAYOUT}>
        <span className="zkm-type-card-title">{copy.loadFailed}</span>
        <span
          className="zkm-type-body"
          style={{ color: "var(--text-secondary)", overflowWrap: "anywhere" }}
        >
          {errorMessage(state.error)}
        </span>
        {settingsPath && (
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            {fmtNodes(copy.servicesDown, {
              settings: <a href={settingsPath}>{copy.endpointSettings}</a>,
            })}
          </span>
        )}
        <PrimaryGradientButton title={copy.retry} onClick={retry} />
        {import.meta.env.VITE_CONFIG_EDITOR === "true" && <PreviewDraftRecovery />}
      </div>
    )
  }
  if (!boot) {
    return <BootSplash />
  }
  return (
    <CurrentSessionContext.Provider value={boot.page.current}>
      <ActiveTabGate boot={boot} />
      <PreBootLayer
        preBoot={boot.page.preBoot}
        page={boot.page}
        landingRate={boot.page.landingRate}
      />
    </CurrentSessionContext.Provider>
  )
}
