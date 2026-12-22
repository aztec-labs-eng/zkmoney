import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { clearAllEndpointOverrides } from "../../config/endpointOverrides"
import type { WebWalletConfig } from "../../config/env"
import { leavePage, reloadPage } from "../../platform/storage/pageExit"
import { EndpointsModal, PreWalletEndpointsModal } from "../parts/EndpointsModal"
import type { OpenSession } from "@obsidion/wallet-features/flows/operations/useOperations"
import type { BootError } from "../../app/pxeBoot"
import { RESET_PATH } from "./ResetScreen"
import { PreviewDraftRecovery } from "../../dev/PreviewDraftRecovery"
import copy from "./BootErrorScreen.copy"

export const BOOT_ERROR_LAYOUT = {
  display: "flex",
  flexDirection: "column",
  justifyContent: "center",
  gap: 16,
  minHeight: "100dvh",
  boxSizing: "border-box",
  padding: "24px 16px",
  maxWidth: 430,
  margin: "0 auto",
} as const

export const clearWalletData = {
  label: copy.clearData,
  run: () => void leavePage(RESET_PATH, true),
}

export function BootErrorScreen({
  stopped,
  onRetry,
  walletOpen,
  config,
  session,
}: {
  stopped?: BootError
  onRetry: () => void
  walletOpen: boolean
  config: WebWalletConfig
  session: OpenSession
}) {
  return (
    <div role="alert" data-testid="boot-error" data-kind={stopped?.kind} style={BOOT_ERROR_LAYOUT}>
      {stopped && (
        <>
          <span className="zkm-type-card-title" style={{ overflowWrap: "anywhere" }}>
            {stopped.title}
          </span>
          <span
            className="zkm-type-body"
            style={{ color: "var(--text-secondary)", overflowWrap: "anywhere" }}
          >
            {stopped.message}
          </span>
        </>
      )}
      {stopped?.kind === "corrupt" ? (
        <PrimaryGradientButton
          title={clearWalletData.label}
          testId="boot-clear-data"
          onClick={clearWalletData.run}
        />
      ) : (
        <>
          <PrimaryGradientButton title={copy.retry} onClick={onRetry} />
          <BootRecovery walletOpen={walletOpen} config={config} session={session} />
        </>
      )}
      {import.meta.env.VITE_CONFIG_EDITOR === "true" && <PreviewDraftRecovery />}
    </div>
  )
}

function BootRecovery({
  walletOpen,
  config,
  session,
}: {
  walletOpen: boolean
  config: WebWalletConfig
  session: OpenSession
}) {
  const [clearError, setClearError] = useState<string>()
  const [editing, setEditing] = useState(false)
  const { endpoints } = config
  const fromSettings = [endpoints.node, endpoints.l1Rpc].some(
    (e) => e.source === "settings" && !e.isDefault,
  )
  const useDefaults = () => {
    const { ok } = clearAllEndpointOverrides()
    if (ok) void reloadPage()
    else setClearError(copy.clearFailed)
  }
  return (
    <>
      {fromSettings && (
        <PrimaryGradientButton
          title={copy.useDefaults}
          buttonStyle="secondary"
          testId="boot-use-default-endpoints"
          onClick={useDefaults}
        />
      )}
      <PrimaryGradientButton
        title={copy.changeEndpoints}
        buttonStyle="secondary"
        testId="boot-change-endpoints"
        onClick={() => setEditing(true)}
      />
      {editing &&
        (walletOpen ? (
          <EndpointsModal session={session} config={config} onClose={() => setEditing(false)} />
        ) : (
          <PreWalletEndpointsModal config={config} onClose={() => setEditing(false)} />
        ))}
      {clearError && (
        <span
          className="zkm-type-body-sm"
          style={{ color: "var(--accent-pink)" }}
          data-testid="boot-clear-error"
        >
          {clearError}
        </span>
      )}
      <span
        className="zkm-type-body-sm"
        style={{ color: "var(--text-secondary)" }}
        data-testid="boot-contact-operator"
      >
        {copy.contactOperator}
      </span>
    </>
  )
}
