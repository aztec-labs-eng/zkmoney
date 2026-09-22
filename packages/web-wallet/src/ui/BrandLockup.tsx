import appIconGlow from "../assets/home/app-icon-glow.svg"
import "./shell.css"

/** App-store tile + wordmark. */
export function BrandLockup() {
  return (
    <div className="ww-brand">
      <span className="ww-brand__tile" aria-hidden>
        <img src={appIconGlow} alt="" />
        <span>zk.</span>
        <span>money</span>
      </span>
      <span className="ww-brand__name">zk.money</span>
    </div>
  )
}
