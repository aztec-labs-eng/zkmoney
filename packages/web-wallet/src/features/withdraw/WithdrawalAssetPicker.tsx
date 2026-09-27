import { useEffect, useId, useRef, useState } from "react"
import { Icon } from "@obsidion/web-ds"
import { useOxideTuple } from "./useOxideTuple"
import {
  withdrawalReceiveAsset,
  withdrawalReceiveAssets,
  type WithdrawalReceiveAssetOption,
} from "./withdrawAssets"
import type { WithdrawalReceiveAsset } from "./withdrawAssets"

/** A labeled listbox over the given output choices; closes on an outside press or Escape. */
export function AssetPicker<A extends WithdrawalReceiveAsset>({
  value,
  options,
  onChange,
  label = "Receive as",
}: {
  value: A
  options: readonly (WithdrawalReceiveAssetOption & { id: A })[]
  onChange: (asset: A) => void
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const listboxId = useId()
  const selected = withdrawalReceiveAsset(value)
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  return (
    <div className="ww-deposit__fact" ref={anchorRef}>
      <span id={labelId}>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className="zkm-btn-reset ww-deposit__pill"
        aria-labelledby={labelId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((current) => !current)}
      >
        <img src={selected.icon} alt="" width={16} height={16} />
        {selected.symbol}
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div id={listboxId} className="ww-deposit__picker" role="listbox" aria-labelledby={labelId}>
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="option"
              className="zkm-btn-reset ww-deposit__picker-row"
              aria-selected={option.id === value}
              onClick={() => {
                onChange(option.id)
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              <img src={option.icon} alt="" width={30} height={30} />
              <span>
                <b>{option.symbol}</b>
                <small>{option.name}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The web withdrawal's picker: what the manifest can deliver, DAI-only until it answers. */
export function WithdrawalAssetPicker(props: {
  value: WithdrawalReceiveAsset
  onChange: (asset: WithdrawalReceiveAsset) => void
  label?: string
}) {
  return <AssetPicker {...props} options={withdrawalReceiveAssets(useOxideTuple() ?? {})} />
}
