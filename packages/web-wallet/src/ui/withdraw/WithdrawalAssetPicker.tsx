import { useId, useRef, useState } from "react"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { Icon } from "@obsidion/web-ds"
import { usePickerDismiss } from "../parts/usePickerDismiss"
import { useSession } from "../../session/session"
import { useOxideTuple } from "@obsidion/wallet-features/flows/withdraw/useOxideTuple"
import { useEthPayoutAvailable } from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import {
  withdrawalReceiveAsset,
  withdrawalReceiveAssets,
  type WithdrawalReceiveAssetOption,
  type WithdrawalReceiveAsset,
} from "@obsidion/wallet-features/withdraw/withdrawAssets"
import { receiveAssetIcon } from "./withdrawAssetIcons/withdrawAssetIcons"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalAssetPicker.copy"

const PICKER_NAMES: Partial<Record<WithdrawalReceiveAsset, string>> = copy.pickerNames

/** A labeled listbox over the given output choices; closes on an outside press or Escape. */
export function AssetPicker<A extends WithdrawalReceiveAsset>({
  value,
  options,
  onChange,
  label = "Receive as",
  inline,
}: {
  value: A
  options: readonly (WithdrawalReceiveAssetOption & { id: A; label?: string })[]
  onChange: (asset: A) => void
  label?: string
  /** Sits inside another field: the label names the button without showing. */
  inline?: boolean
}) {
  const [open, setOpen] = useState(false)
  const listboxId = useId()
  const selected = withdrawalReceiveAsset(value)
  const shown = options.find((o) => o.id === value)?.label ?? selected.symbol
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  usePickerDismiss(open, setOpen, anchorRef, triggerRef)

  return (
    <div className="ww-deposit__fact" ref={anchorRef}>
      {!inline && <span>{label}</span>}
      <button
        ref={triggerRef}
        type="button"
        className="zkm-btn-reset ww-deposit__pill"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={() => setOpen((current) => !current)}
      >
        <img src={receiveAssetIcon(selected.id)} alt="" width={16} height={16} />
        {shown}
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div
          id={listboxId}
          className="zkm-menu-surface ww-deposit__picker"
          role="listbox"
          aria-label={label}
          // A label around the picker would send a press on the padding to its input.
          onClick={(event) => event.preventDefault()}
        >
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
              <img src={receiveAssetIcon(option.id)} alt="" width={30} height={30} />
              <span>
                <b>{option.label ?? option.symbol}</b>
                <small>{PICKER_NAMES[option.id] ?? option.name}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The web withdrawal's picker: what the manifest can deliver, DAI-only until it answers. `only`
 * narrows that to what the destination accepts.
 */
export function WithdrawalAssetPicker({
  only,
  tuple,
  bearer,
  ...props
}: {
  value: WithdrawalReceiveAsset
  onChange: (asset: WithdrawalReceiveAsset) => void
  label?: string
  inline?: boolean
  only?: readonly WithdrawalReceiveAsset[]
  /** The deployment the burn uses, null while it is unread; the pinned one's when absent. */
  tuple?: OxideEnvTuple | null
  /** A bearer cash-out, which `withdrawalReceiveAssets` offers no ETH. */
  bearer?: boolean
}) {
  const session = useSession()
  const active = useOxideTuple(session, tuple === undefined)
  const ethPayout = useEthPayoutAvailable(session, tuple) === true
  const options = withdrawalReceiveAssets((tuple === undefined ? active : tuple) ?? {}, {
    bearer,
    ethPayout,
  })
  return (
    <AssetPicker {...props} options={only ? options.filter((o) => only.includes(o.id)) : options} />
  )
}
