import { useSearchParams } from "react-router-dom"
import { envDisplayName } from "../domain"
import { useServices } from "../services/ServicesContext"

/** ?env= filter state, shared by the tab screens (Overview deep links set it). */
export function useEnvFilter(): [string | null, (envId: string | null) => void] {
  const [searchParams, setSearchParams] = useSearchParams()
  const setEnv = (envId: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (envId) next.set("env", envId)
    else next.delete("env")
    setSearchParams(next, { replace: true })
  }
  return [searchParams.get("env"), setEnv]
}

export function EnvFilterChips({
  value,
  onChange,
}: {
  value: string | null
  onChange: (envId: string | null) => void
}) {
  const { manifest } = useServices()
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button
        type="button"
        className={["rk-chip", value == null && "rk-chip--active"].filter(Boolean).join(" ")}
        onClick={() => onChange(null)}
      >
        All environments
      </button>
      {manifest.environments().map((env) => (
        <button
          key={env.id}
          type="button"
          className={["rk-chip", value === env.id && "rk-chip--active"].filter(Boolean).join(" ")}
          onClick={() => onChange(env.id)}
        >
          {envDisplayName(env)}
        </button>
      ))}
    </div>
  )
}
