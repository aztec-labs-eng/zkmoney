import { useId, useState } from "react"
import { Icon } from "@obsidion/web-ds"
import {
  WITHDRAWAL_RECEIVE_ASSETS,
  withdrawalReceiveAsset,
  type WithdrawalReceiveAsset,
} from "./withdrawAssets"

export function WithdrawalAssetPicker({
  value,
  onChange,
}: {
  value: WithdrawalReceiveAsset
  onChange: (asset: WithdrawalReceiveAsset) => void
}) {
  const [open, setOpen] = useState(false)
  const labelId = useId()
  const listboxId = useId()
  const selected = withdrawalReceiveAsset(value)

  return (
    <div className="ww-deposit__fact" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <span id={labelId}>Receive as</span>
      <button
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
        <div
          id={listboxId}
          className="ww-deposit__picker"
          role="listbox"
          aria-labelledby={labelId}
        >
          {WITHDRAWAL_RECEIVE_ASSETS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="option"
              className="zkm-btn-reset ww-deposit__picker-row"
              aria-selected={option.id === value}
              onClick={() => {
                onChange(option.id)
                setOpen(false)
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
