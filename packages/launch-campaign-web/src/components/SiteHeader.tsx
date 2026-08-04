import zkMoneyIcon from "../assets/zkMoneyIcon.png"
import { TAG_SUFFIX } from "../config"
import { EarlyAccessBadge } from "./EarlyAccessBadge"

/**
 * Campaign top bar. Before signup it shows the brand lockup; afterwards the user's own tag
 * takes its place. The early-access badge sits top right throughout.
 */
export function SiteHeader({ handle, badge = true }: { handle?: string; badge?: boolean }) {
  return (
    <header className="lc-header">
      <div className="lc-header__inner">
        <div className="lc-brand">
          <img className="lc-brand__mark" src={zkMoneyIcon} alt="" width={36} height={36} />
          <span className="lc-brand__lockup">
            {handle ? (
              <>
                <span className="lc-brand__name">@{handle}</span>
                <span className="lc-brand__byline">{TAG_SUFFIX}</span>
              </>
            ) : (
              <>
                <span className="lc-brand__name">zk.money</span>
                <span className="lc-brand__byline">by Aztec Labs</span>
              </>
            )}
          </span>
        </div>
        {badge && <EarlyAccessBadge />}
      </div>
    </header>
  )
}
