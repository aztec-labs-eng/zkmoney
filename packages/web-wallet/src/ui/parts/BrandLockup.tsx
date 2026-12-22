import { Link, useInRouterContext } from "react-router-dom"
import brandCopy from "./brand/brand.copy"
import { BrandTile } from "./brand/BrandTile/BrandTile"
import copy from "./BrandLockup.copy"
import "../shell/shell.css"

export function BrandLockup({ onClick, ariaLabel }: { onClick?: () => void; ariaLabel?: string }) {
  const inRouter = useInRouterContext()
  const body = (
    <>
      <BrandTile />
      <span className="ww-brand__name">{brandCopy.name}</span>
    </>
  )
  if (onClick)
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-brand"
        aria-label={ariaLabel}
        onClick={onClick}
      >
        {body}
      </button>
    )
  if (!inRouter) return <div className="ww-brand">{body}</div>
  return (
    <Link to="/" className="ww-brand" aria-label={copy.home}>
      {body}
    </Link>
  )
}
