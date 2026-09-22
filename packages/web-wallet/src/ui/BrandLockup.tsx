import { Link } from "react-router-dom"
import appIconGlow from "../assets/home/app-icon-glow.svg"
import "./shell.css"

/** App-store tile + wordmark. A link to the wallet's front door, as every site's logo is. */
export function BrandLockup() {
  return (
    <Link to="/" className="ww-brand" aria-label="zk.money home">
      <span className="ww-brand__tile" aria-hidden>
        <img src={appIconGlow} alt="" />
        <span>zk.</span>
        <span>money</span>
      </span>
      <span className="ww-brand__name">zk.money</span>
    </Link>
  )
}
