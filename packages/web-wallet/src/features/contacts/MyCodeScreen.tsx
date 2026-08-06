import { useCallback, useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { IssuedConnectStorage } from "@obsidion/front-core"
import {
  Card,
  GradientInitialAvatar,
  PrimaryGradientButton,
  ScreenNavBar,
  avatarColors,
} from "@obsidion/web-ds"
import { showReportableError } from "../../errors/errorModal"
import { renderSVG } from "uqr"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { useCopy } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { mintMyConnectLink } from "./myCode"

/** "My code": a fresh single-use connect QR + copyable link in the tag-bearing shape released
 *  mobile parsers accept ({tag}.zk.money/connect#<packet>). One mint per visit; retry on failure. */
export function MyCodeScreen() {
  const navigate = useNavigate()
  const { copied, copy } = useCopy()
  const [payload, setPayload] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ownTag = loadWalletIdentity()?.handle

  const mint = useCallback(async () => {
    setPayload(null)
    setError(null)
    try {
      const msk = await getAuthService().getSecretKey()
      if (!msk) throw new Error("wallet locked")
      const identity = loadWalletIdentity()
      const link = await mintMyConnectLink({
        ownTag: identity?.handle,
        masterSecret: msk,
        chain: getConfig().network,
        l2Address: identity?.address,
        record: (uuid) => IssuedConnectStorage.get().recordHandshake(uuid),
      })
      setPayload(link)
    } catch (e) {
      console.warn("[MyCodeScreen] mint failed", e)
      showReportableError(e, "contacts:my-code", {
        message: "Couldn't generate code — try again in a moment",
      })
      setError("Couldn't generate code — try again in a moment")
    }
  }, [])

  useEffect(() => {
    void mint()
  }, [mint])

  return (
    <div className="ww-flow">
      <ScreenNavBar title="My code" onLeading={() => navigate("/contacts")} />

      {ownTag && (
        <section style={{ textAlign: "center", padding: "24px 0 8px" }}>
          <GradientInitialAvatar
            name={ownTag}
            colors={avatarColors(ownTag)}
            size={72}
            style={{ margin: "0 auto" }}
          />
          <div style={{ fontSize: 22, fontWeight: 700, marginTop: 12 }}>@{ownTag}</div>
          <div style={{ color: "var(--text-secondary)", fontSize: 13, marginTop: 2 }}>zk.money</div>
        </section>
      )}

      {error ? (
        <div style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 16 }}>
          <PrimaryGradientButton title="Retry" onClick={() => void mint()} />
        </div>
      ) : payload ? (
        <>
          <Card radius={20} padding={16} style={{ marginTop: 20, alignSelf: "center" }}>
            <div
              aria-label="My connect QR code"
              style={{ width: 240, height: 240, borderRadius: 12, overflow: "hidden" }}
              dangerouslySetInnerHTML={{ __html: renderSVG(payload) }}
            />
          </Card>
          <div
            style={{
              textAlign: "center",
              marginTop: 16,
              color: "var(--text-secondary)",
              fontSize: 13,
              wordBreak: "break-all",
              padding: "0 8px",
            }}
          >
            {payload}
          </div>
          <div style={{ marginTop: 16 }}>
            <PrimaryGradientButton
              title={copied ? "Copied!" : "Copy link"}
              onClick={() => void copy(payload)}
            />
          </div>
        </>
      ) : (
        <Card style={{ marginTop: 24 }}>
          <div style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}>
            Generating code…
          </div>
        </Card>
      )}
    </div>
  )
}
