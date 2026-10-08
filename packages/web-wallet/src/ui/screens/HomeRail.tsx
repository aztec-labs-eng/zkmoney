import { useRef, useState } from "react"
import { Icon } from "@obsidion/web-ds"
import { useSavings } from "@obsidion/front-core"
import { useNavigate } from "react-router-dom"
import earnCoin from "../../assets/home/earn-coin.webp"
import gift from "../../assets/home/gift.webp"
import iosApp from "../../assets/home/ios-app.webp"
import quickFresh from "../../assets/home/quick-fresh.webp"
import quickPaylink from "../../assets/home/quick-paylink.webp"
import shareTag from "../../assets/home/share-tag.webp"
import { ShareTagModal } from "../../features/contacts/ShareTagModal"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { apyPercent } from "../../features/savings/EarningsCalculator"
import { useFreshAddressAvailable } from "../../features/withdraw/freshAddressAvailability"
import { useCopy, useLinkSharing } from "../hooks"

const QUICK_SLIDES = [
  {
    id: "fresh",
    label: "Withdraw to a fresh address",
    title: "Exit money to a fresh address",
    body: "Withdraw to a new address and add gas simultaneously. Full onchain privacy.",
    art: quickFresh,
    path: "/withdraw/fresh",
  },
  {
    id: "paylink",
    label: "Create payment link",
    title: "Send money to anyone via paylink",
    body: "Generate a shareable paylink. You can pay anyone, no account needed.",
    art: quickPaylink,
    path: "/links/new",
  },
]

/** The rail's promo slides, one per view. The row scrolls natively; the arrows only move it. */
function QuickActions() {
  const navigate = useNavigate()
  const row = useRef<HTMLDivElement>(null)
  const fresh = useFreshAddressAvailable() === true
  const savings = useSavings()
  const apy = savings.position?.apy
  const slides = [
    ...(savings.available
      ? [
          {
            id: "savings",
            label: "Open Savings",
            title:
              apy === undefined
                ? "Earn on your savings"
                : `Earn a variable ${apyPercent(apy)} APY on your savings`,
            body: "Move funds from your balance and watch the cents tick up in real time.",
            art: earnCoin,
            path: "/savings",
          },
        ]
      : []),
    ...QUICK_SLIDES.filter((slide) => slide.id !== "fresh" || fresh),
  ]
  const paged = slides.length > 1
  const scrollRow = (views: number) =>
    row.current?.scrollBy({ left: views * row.current.clientWidth, behavior: "smooth" })

  return (
    <div className="ww-quick">
      <div className="ww-quick__head">
        <span>Quick actions</span>
        {paged && (
          <span className="ww-quick__arrows">
            <button
              type="button"
              className="zkm-btn-reset"
              aria-label="Scroll back"
              onClick={() => scrollRow(-1)}
            >
              <Icon name="chevron-right" size={8.5} color="#fff" />
            </button>
            <button
              type="button"
              className="zkm-btn-reset"
              aria-label="Scroll forward"
              onClick={() => scrollRow(1)}
            >
              <Icon name="chevron-right" size={8.5} color="#fff" />
            </button>
          </span>
        )}
      </div>
      <div className="ww-quick__slides" ref={row}>
        {slides.map((slide, i) => (
          <button
            key={slide.id}
            type="button"
            className={`zkm-btn-reset ww-banner ww-quick__slide ww-quick__slide--${slide.id}`}
            aria-label={slide.label}
            onClick={() => navigate(slide.path)}
          >
            <span className="ww-banner__text">
              <span className="ww-banner__title">{slide.title}</span>
              <span className="ww-banner__body">{slide.body}</span>
            </span>
            {paged && (
              <span className="ww-quick__stepper">
                <span className="ww-quick__track">
                  <span style={{ width: `${(100 * (i + 1)) / slides.length}%` }} />
                </span>
                {i + 1}/{slides.length}
              </span>
            )}
            <img src={slide.art} alt="" />
          </button>
        ))}
      </div>
    </div>
  )
}

/** The desktop rail beside the wallet card: the promo slides, Share @tag, the invite card, the iOS note. */
export function HomeRail() {
  const identity = loadWalletIdentity()
  const [inviteOpen, setInviteOpen] = useState(true)
  const [shareTagOpen, setShareTagOpen] = useState(false)
  const inviteLink = `invite.zk.money/@${identity?.handle ?? ""}`
  const inviteUrl = `https://${inviteLink}`
  const { copied: inviteCopied, copy: copyInvite } = useCopy()
  // Share falls back to the clipboard where the Web Share API is absent, and says so.
  const { copied: inviteShared, share: shareInvite } = useLinkSharing(inviteUrl, "Invite friends")

  return (
    <>
      <aside className="ww-home__rail">
        <QuickActions />

        <button
          type="button"
          className="zkm-btn-reset ww-banner ww-banner--row"
          onClick={() => setShareTagOpen(true)}
        >
          <img src={shareTag} alt="" />
          <span className="ww-banner__text">
            <span className="ww-banner__title">Share your @tag</span>
            <span className="ww-banner__body">Let your friend find you directly.</span>
          </span>
          <span className="ww-banner__chevron">
            <Icon name="chevron-right" size={8.5} color="#fff" />
          </span>
        </button>

        {inviteOpen && (
          <div className="ww-invite-card">
            <span className="ww-invite-card__title">Invite friends</span>
            <button
              type="button"
              className="zkm-btn-reset ww-invite-card__close"
              aria-label="Dismiss"
              onClick={() => setInviteOpen(false)}
            >
              <Icon name="x" size={14} />
            </button>
            <img className="ww-invite-card__art" src={gift} alt="" />
            <div className="ww-invite-card__field">
              <span>Referral link</span>
              <code>{inviteLink}</code>
              <button
                type="button"
                className="zkm-btn-reset"
                aria-label={inviteCopied ? "Copied" : "Copy referral link"}
                onClick={() => void copyInvite(inviteUrl)}
              >
                <Icon name={inviteCopied ? "check" : "copy"} size={16} />
              </button>
            </div>
            <div className="ww-invite-card__buttons">
              <button
                type="button"
                className="zkm-btn-reset"
                onClick={() => void copyInvite(inviteUrl)}
              >
                {inviteCopied ? "Copied!" : "Copy link"}
              </button>
              <button type="button" className="zkm-btn-reset" onClick={() => void shareInvite()}>
                {inviteShared ? "Link copied!" : "Share"}
                <Icon name="share-box" size={20} color="#fff" />
              </button>
            </div>
          </div>
        )}

        <div className="ww-banner ww-banner--row ww-banner--ios">
          <img src={iosApp} alt="" />
          <span className="ww-banner__text">
            <span className="ww-banner__title">iOS app release</span>
            <span className="ww-banner__body">Coming out soon.</span>
          </span>
        </div>
      </aside>
      {shareTagOpen && <ShareTagModal onClose={() => setShareTagOpen(false)} />}
    </>
  )
}
