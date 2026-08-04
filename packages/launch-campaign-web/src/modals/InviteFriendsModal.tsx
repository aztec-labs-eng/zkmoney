import { useEffect, useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { GiftIcon, PlatformIcon } from "../components/icons"
import { Modal } from "../components/Modal"
import { ReferralLinkField } from "../components/ReferralLinkField"
import { referralLink, referralLinkLabel } from "../config"
import { INVITE } from "../copy"
import { copyToClipboard, inviteMessage, openCompose, SHARE_TARGETS } from "../lib/share"

/** How long "✓ Copied!" stays before reverting. Not specified in the frames. */
const COPIED_RESET_MS = 2000

/**
 * Referral link sharing. This row never completes — referrals are ongoing — so there is no
 * success screen, matching the frames.
 */
export function InviteFriendsModal({ handle, onClose }: { handle: string; onClose: () => void }) {
  // A counter rather than a flag: copying again while the confirmation is still up re-arms the
  // timer instead of inheriting the first click's deadline.
  const [copyCount, setCopyCount] = useState(0)
  const [sheetOpen, setSheetOpen] = useState(false)
  const copied = copyCount > 0
  const link = referralLink(handle)
  const label = referralLinkLabel(handle)

  useEffect(() => {
    if (!copyCount) return
    const id = window.setTimeout(() => setCopyCount(0), COPIED_RESET_MS)
    return () => window.clearTimeout(id)
  }, [copyCount])

  const copy = async () => {
    if (await copyToClipboard(link)) setCopyCount((count) => count + 1)
  }

  if (sheetOpen) {
    return (
      <Modal title={INVITE.shareSheetTitle} onClose={() => setSheetOpen(false)} width={320}>
        <div className="lc-sheet">
          <h2 className="lc-sheet__title">{INVITE.shareSheetTitle}</h2>
          <ul className="lc-sheet__grid">
            {SHARE_TARGETS.map((target) => (
              <li key={target.id}>
                <button
                  type="button"
                  className="lc-sheet__target"
                  onClick={() => {
                    const url = target.composeUrl?.(INVITE.message, link)
                    // Signal and Discord have no web compose intent, so the message is copied
                    // for the user to paste instead.
                    if (url) openCompose(url)
                    else void copyToClipboard(inviteMessage(link))
                  }}
                >
                  <span className="lc-sheet__icon">
                    {target.id === "x" ? (
                      <Icon name="x-logo" size={20} />
                    ) : (
                      <PlatformIcon target={target.id} />
                    )}
                  </span>
                  <span className="lc-sheet__label">{target.label}</span>
                </button>
              </li>
            ))}
          </ul>
          <ReferralLinkField label={label} copied={copied} onCopy={copy} />
        </div>
      </Modal>
    )
  }

  return (
    <Modal title={INVITE.title} onClose={onClose} width={340}>
      <div className="lc-invite">
        <p className="lc-share__badge">{INVITE.badge}</p>
        <h2 className="lc-share__title">{INVITE.title}</h2>
        <p className="lc-share__body">{INVITE.subtext}</p>

        <div className="lc-invite__art">
          <span className="lc-invite__gift" aria-hidden="true">
            <GiftIcon size={44} />
          </span>
          <span className="lc-invite__chip">
            <span className="lc-invite__chip-title">{INVITE.chipTitle}</span>
            <span className="lc-invite__chip-reward">{INVITE.chipReward}</span>
          </span>
        </div>

        <ReferralLinkField label={label} copied={copied} onCopy={copy} />

        <div className="lc-invite__buttons">
          <button type="button" className="lc-secondarybutton" onClick={copy}>
            {copied ? (
              <>
                <Icon name="check" size={12} color="var(--accent-green)" strokeWidth={2.6} />
                {INVITE.copied}
              </>
            ) : (
              INVITE.copy
            )}
          </button>
          <PrimaryGradientButton title={INVITE.share} onClick={() => setSheetOpen(true)} />
        </div>
      </div>
    </Modal>
  )
}
