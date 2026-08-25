import { useCallback, useEffect, useRef, useState } from "react"
import { IssuedConnectStorage } from "@obsidion/front-core"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { GradientQrCard } from "../../ui/GradientQrCard"
import { Modal } from "../../ui/Modal"
import { useCopy, useLinkSharing } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { mintMyConnectLink } from "./myCode"

/** "Share @tag": a fresh single-use connect QR. One mint per open; retry on failure.
 *
 *  The link's host is this deploy's own and carries no identity — the tag rides inside the packet
 *  — so the two affordances split by what each is good for: Share hands out the link, and the
 *  handle the card's band displays is also what Copy @tag puts on the clipboard, ready to paste
 *  into someone else's tag search. */
export function ShareTagModal({ onClose }: { onClose: () => void }) {
  const [payload, setPayload] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const ownTag = loadWalletIdentity()?.handle
  const handle = ownTag ? `${ownTag}.zk.money` : undefined
  const { copied: linkCopied, share } = useLinkSharing(payload ?? undefined, "My zk.money tag")
  const { copied: tagCopied, copy: copyTag } = useCopy()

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
      // Owned here rather than raised to the global error modal: a failed mint is recoverable in
      // place, and stacking a report dialog over this sheet buries the Retry behind it.
      console.warn("[ShareTagModal] mint failed", e)
      setError(true)
    }
  }, [])

  // The mint writes a handshake uuid to the ledger, so StrictMode's dev double-effect must not
  // run it twice and strand one nobody can connect back to.
  const minted = useRef(false)
  useEffect(() => {
    if (minted.current) return
    minted.current = true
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
              label={handle ?? payload}
              ariaLabel="My connect QR code"
              copied={tagCopied}
              onCopy={() => void copyTag(handle ?? payload)}
            />
            <div className="ww-share-modal__buttons">
              <PrimaryGradientButton
                title={linkCopied ? "Link copied!" : "Share"}
                buttonStyle="dark"
                leadingIcon="share-forward"
                onClick={() => void share()}
              />
              <PrimaryGradientButton
                title={tagCopied ? "Copied!" : "Copy @tag"}
                buttonStyle="dark"
                onClick={() => void copyTag(handle ?? payload)}
              />
            </div>
          </>
        ) : error ? (
          <>
            <span className="ww-share-tag__pending">
              Couldn't generate your code. Check your connection and try again.
            </span>
            <PrimaryGradientButton title="Retry" onClick={() => void mint()} />
          </>
        ) : (
          <span className="ww-share-tag__pending">Generating code…</span>
        )}
      </div>
    </Modal>
  )
}
