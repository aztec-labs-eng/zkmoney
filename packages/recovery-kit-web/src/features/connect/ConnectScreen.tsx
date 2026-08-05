import { useState } from "react"
import {
  AuroraBackground,
  Card,
  ChoiceCardGroup,
  GradientText,
  IconCircle,
  NumberedStepRow,
  PrimaryGradientButton,
  Toast,
} from "@obsidion/web-ds"
import { Navigate, useNavigate } from "react-router-dom"
import type { ConnectedAccount } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { useSession } from "../../state/SessionProvider"
import { AccountMatrix } from "./AccountMatrix"
import { QrImportModal } from "./QrImportModal"
import "../../ui/shell.css"

/** Welcome gate: nothing else is reachable until an account is connected (mocked ceremonies). */
export function ConnectScreen() {
  const { connect } = useServices()
  const { account, setAccount } = useSession()
  const navigate = useNavigate()
  const [method, setMethod] = useState<string | null>("passkey")
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [qrOpen, setQrOpen] = useState(false)
  const [pending, setPending] = useState<ConnectedAccount | null>(null)

  if (account) return <Navigate to="/overview" replace />

  const start = async () => {
    setError(null)
    if (method === "qr") {
      setQrOpen(true)
      return
    }
    setConnecting(true)
    try {
      setPending(await connect.connectWithPasskey())
    } catch (e) {
      setError(e instanceof Error ? e.message : "Passkey sign-in failed")
    } finally {
      setConnecting(false)
    }
  }

  const importSecret = async (payload: string) => {
    setPending(await connect.importMasterSecret(payload))
    setQrOpen(false)
  }

  const enter = () => {
    if (!pending) return
    setAccount(pending)
    navigate("/overview", { replace: true })
  }

  return (
    <div className="rk-onboard">
      <div className="rk-onboard__brand">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="rk-onboard__brand-inner">
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <IconCircle name="lock-shield" size={52} glyphSize={24} />
            <GradientText gradient="brand" size={44} weight={700}>
              zk.money
            </GradientText>
          </div>
          <GradientText gradient="title" size={40}>
            Find and recover your funds
          </GradientText>
          <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: 0 }}>
            The Recovery Kit works even when zk.money services don't. Connect your account, scan
            every network version, and bring your money home.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <NumberedStepRow icon="search">
              Scans every rollup version and portal for anything recoverable
            </NumberedStepRow>
            <NumberedStepRow icon="key">
              Signs with your passkey, or a master secret imported from your phone
            </NumberedStepRow>
            <NumberedStepRow icon="lock">
              Runs entirely in this browser, against the signed manifest
            </NumberedStepRow>
          </div>
        </div>
      </div>
      <div className="rk-onboard__pane">
        <Card padding={24} className="rk-onboard-card">
          {pending ? (
            <>
              <AccountMatrix account={pending} />
              <PrimaryGradientButton title="Enter Recovery Kit" onClick={enter} />
              <button
                type="button"
                className="zkm-btn-reset rk-linkbtn"
                onClick={() => setPending(null)}
              >
                Use a different method
              </button>
            </>
          ) : (
            <>
              <span className="zkm-type-title-sm">Connect your account</span>
              <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: 0 }}>
                Your keys are derived locally and never leave this browser.
              </p>
              <ChoiceCardGroup
                value={method}
                onChange={setMethod}
                options={[
                  {
                    value: "passkey",
                    title: "Sign in with your passkey",
                    description: "The same passkey you use with zk.money.",
                    icon: "fingerprint",
                  },
                  {
                    value: "qr",
                    title: "Import your master secret key",
                    description: "From the recovery QR on your phone.",
                    icon: "qr-code",
                  },
                ]}
              />
              {error && <Toast kind="error" message={error} />}
              <PrimaryGradientButton
                title={connecting ? "Waiting for your passkey…" : "Connect"}
                isLoading={connecting}
                onClick={start}
              />
            </>
          )}
        </Card>
      </div>
      <QrImportModal open={qrOpen} onClose={() => setQrOpen(false)} onImport={importSecret} />
    </div>
  )
}
