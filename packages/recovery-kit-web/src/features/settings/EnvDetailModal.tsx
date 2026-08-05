import { useEffect, useState } from "react"
import {
  ConfirmationSheetDetailRow,
  GlassRowCard,
  Modal,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import type { Environment, EnvironmentEndpoints } from "../../domain"
import { envDisplayName } from "../../domain"
import { useServices } from "../../services/ServicesContext"

const ENDPOINT_FIELDS: { key: keyof EnvironmentEndpoints; label: string }[] = [
  { key: "l1Rpc", label: "L1 RPC" },
  { key: "node", label: "L2 node" },
  { key: "snapshot", label: "Snapshot" },
  { key: "tee", label: "TEE" },
  { key: "fpc", label: "FPC" },
]

/** Per-environment endpoint overrides plus the manifest entry this environment came from. */
export function EnvDetailModal({ env, onClose }: { env: Environment | null; onClose: () => void }) {
  const { manifest } = useServices()
  const [values, setValues] = useState<Partial<EnvironmentEndpoints>>({})
  const [pinnedHashes, setPinnedHashes] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!env) return
    setSaved(false)
    setValues({ ...env.endpoints, ...manifest.getOverrides(env.id) })
    void manifest.load().then((m) => setPinnedHashes(m.pinnedHashes))
  }, [env, manifest])

  if (!env) return null

  const save = () => {
    manifest.setOverride(env.id, values)
    setSaved(true)
  }

  return (
    <Modal open onClose={onClose} title={`${envDisplayName(env)} endpoints`} width={540}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p className="zkm-type-body" style={{ color: "var(--text-secondary)", margin: 0 }}>
          Defaults come from the signed manifest entry for this environment. Anything you override
          here applies to this browser only.
        </p>
        {ENDPOINT_FIELDS.filter((f) => env.endpoints[f.key] !== undefined).map((field) => (
          <TextField
            key={field.key}
            label={field.label}
            value={values[field.key] ?? ""}
            onChange={(value) => {
              setSaved(false)
              setValues((prev) => ({ ...prev, [field.key]: value }))
            }}
          />
        ))}
        <GlassRowCard rowSpacing={8}>
          <ConfirmationSheetDetailRow label="Portal" value={env.portalName} />
          <ConfirmationSheetDetailRow
            label="Portal address"
            value={<span className="rk-mono">{env.portalAddress}</span>}
          />
          {Object.entries(pinnedHashes).map(([name, hash]) => (
            <ConfirmationSheetDetailRow
              key={name}
              label={`Pinned ${name}`}
              value={<span className="rk-mono">{hash.slice(0, 18)}…</span>}
            />
          ))}
        </GlassRowCard>
        <PrimaryGradientButton title={saved ? "Saved" : "Save overrides"} onClick={save} />
      </div>
    </Modal>
  )
}
