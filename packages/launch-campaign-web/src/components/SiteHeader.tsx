import zkMoneyIcon from "../assets/zkMoneyIcon.png"
import { CountdownPill } from "./CountdownPill"

export interface SiteHeaderProps {
  daysUntilLaunch: number
}

/** Campaign top bar: brand lockup on the left, launch countdown on the right. */
export function SiteHeader({ daysUntilLaunch }: SiteHeaderProps) {
  return (
    <header className="lc-header">
      <div className="lc-header__inner">
        <a className="lc-brand" href="/">
          <img className="lc-brand__mark" src={zkMoneyIcon} alt="" width={44} height={44} />
          <span className="lc-brand__lockup">
            <span className="lc-brand__name">zk.money</span>
            <span className="lc-brand__byline">by Aztec Labs</span>
          </span>
        </a>
        <CountdownPill days={daysUntilLaunch} />
      </div>
    </header>
  )
}
