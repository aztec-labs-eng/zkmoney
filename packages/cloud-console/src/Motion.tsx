import { useEffect, useLayoutEffect, useState, type ReactNode } from "react"

export function Collapse({
  expanded,
  children,
  id,
}: {
  expanded: boolean
  children: ReactNode
  id?: string
}) {
  return (
    <div className="motion-collapse" data-expanded={expanded} inert={!expanded} id={id}>
      <div className="motion-collapse-content">{children}</div>
    </div>
  )
}

export function DetailPresence({
  id,
  children,
}: {
  id?: string
  children: (id: string) => ReactNode
}) {
  const [retained, setRetained] = useState(id)
  useLayoutEffect(() => {
    if (id) {
      setRetained(id)
      return
    }
    const preference = matchMedia("(prefers-reduced-motion: reduce)")
    const finish = () => setRetained(undefined)
    if (preference.matches) {
      finish()
      return
    }
    const timer = setTimeout(finish, 240)
    preference.addEventListener("change", finish)
    return () => {
      clearTimeout(timer)
      preference.removeEventListener("change", finish)
    }
  }, [id])
  const visible = id ?? retained
  if (!visible) return null
  return (
    <div className="detail-presence" data-exiting={!id} inert={!id} aria-hidden={!id || undefined}>
      {children(visible)}
    </div>
  )
}

// Components using this must be keyed by their environment, source and query or record identity.
export function usePreviousReady<T>(result: { status: string; data?: T }) {
  const [previous, setPrevious] = useState<T>()
  useEffect(() => {
    if (result.status === "ready") setPrevious(result.data)
    else if (result.status === "error") setPrevious(undefined)
  }, [result.status, result.data])
  return result.status === "ready"
    ? result.data
    : result.status === "loading"
    ? previous
    : undefined
}
