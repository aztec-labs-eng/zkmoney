import appIconGlow from "../../../assets/home/app-icon-glow.svg"
import "../../shell.css"

/** A square tile with a glow under the "zk." / "money" wordmark. */
export function BrandTile({ className }: { className?: string }) {
  return (
    <span className={className ? `ww-brand__tile ${className}` : "ww-brand__tile"} aria-hidden>
      <img src={appIconGlow} alt="" />
      <span>zk.</span>
      <span>money</span>
    </span>
  )
}
