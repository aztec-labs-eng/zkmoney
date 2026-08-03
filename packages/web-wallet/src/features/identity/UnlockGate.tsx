import { useState, type ReactNode } from "react"
import { Navigate } from "react-router-dom"
import { useAccountContext } from "@obsidion/front-core"
import { PrimaryGradientButton, Toast } from "@obsidion/web-ds"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { BootSplash } from "../../ui/PxeBoot"

/**
 * Holds the wallet surface until the account is unlocked. The MSK lives in
 * memory only (`WebAlphaAuthService`), so a refreshed session lands here: one
 * passkey assertion re-derives it (`unlock`), then front-core's `retryUnlock`
 * installs the recovered account. A device whose AccountStorage record is gone
 * is routed to /enter, the full passkey re-entry flow.
 */
export function UnlockGate({ children }: { children: ReactNode }) {
  const { obsidionAccount, accountExists, unlockError, retryUnlock } = useAccountContext()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  if (obsidionAccount) return <>{children}</>
  if (accountExists === false) return <Navigate to="/enter" replace />
  // Storage probe / auto-restore still in flight — front-core's mount effect
  // sets either obsidionAccount or unlockError when it lands.
  if (!unlockError) return <BootSplash />

  const unlock = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await getAuthService().unlock()
      await retryUnlock()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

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
      <div style={{ textAlign: "center", padding: "48px 0 16px" }}>
        <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
          Welcome back
        </h1>
        <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
          Your keys never leave this device — unlock with your passkey to open the wallet.
        </p>
      </div>
      {error && (
        <div style={{ marginTop: 16 }}>
          <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}
      <div style={{ marginTop: "auto", padding: "24px 0" }}>
        <PrimaryGradientButton title="Unlock with passkey" isLoading={busy} onClick={unlock} />
      </div>
    </div>
  )
}
