import { useCallback, useEffect, useState } from "react"
import { IssuedConnectStorage, qrPayloadDisplayLabel } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { GradientQrCard } from "../../ui/GradientQrCard"
import { Modal } from "../../ui/Modal"
import { useLinkSharing } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { mintMyConnectLink } from "./myCode"

/** "Share @tag": a fresh single-use connect QR. One mint per open; retry on failure.
 *
 *  The link's host is this deploy's own and carries no identity — the tag rides inside the packet
 *  — so the card's band shows the sharer's handle rather than the link, which would read as the
 *  same wallet origin for everyone. Share / Copy hand out the link itself. */
export function ShareTagModal({ onClose }: { onClose: () => void }) {
  const [payload, setPayload] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const ownTag = loadWalletIdentity()?.handle
  const { copied, copy, share } = useLinkSharing(payload ?? undefined, "My zk.money tag")

  const mint = useCallback(async () => {
    setPayload(null)
    setError(false)
    try {
      const msk = await getAuthService().getSecretKey()
      if (!msk) throw new Error("wallet locked")
      const identity = loadWalletIdentity()
      setPayload(
        await mintMyConnectLink({
          ownTag: identity?.handle,
          masterSecret: msk,
          chain: getConfig().network,
          l2Address: identity?.address,
          record: (uuid) => IssuedConnectStorage.get().recordHandshake(uuid),
        }),
      )
    } catch (e) {
      showReportableError(e, "contacts:my-code", {
        message: "Couldn't generate code — try again in a moment",
      })
      setError(true)
    }
  }, [])

  useEffect(() => {
    void mint()
  }, [mint])

  return (
    <Modal variant="create" label="Share @tag" onClose={onClose}>
      <div className="ww-create-modal__body ww-share-tag">
        <div className="ww-share-tag__head">
          <GradientText size={24} weight={700}>
            Share @tag
          </GradientText>
          <span className="ww-share-tag__subtitle">Let your friends find you</span>
        </div>

        {payload ? (
          <>
            <GradientQrCard
              payload={payload}
              label={ownTag ? `${ownTag}.zk.money` : qrPayloadDisplayLabel(payload)}
              ariaLabel="My connect QR code"
              copied={copied}
              onCopy={() => void copy()}
            />
            <div className="ww-share-modal__buttons">
              <PrimaryGradientButton
                title="Share"
                buttonStyle="dark"
                leadingIcon="share-forward"
                onClick={() => void share()}
              />
              <PrimaryGradientButton
                title={copied ? "Copied!" : "Copy @tag"}
                buttonStyle="dark"
                onClick={() => void copy()}
              />
            </div>
          </>
        ) : error ? (
          <PrimaryGradientButton title="Retry" onClick={() => void mint()} />
        ) : (
          <span className="ww-share-tag__pending">Generating code…</span>
        )}
      </div>
    </Modal>
  )
}
