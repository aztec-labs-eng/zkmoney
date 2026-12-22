import { useId, useRef, useState } from "react"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import { tokenAmount } from "../parts/format"
import type { FasterWithdrawal } from "@obsidion/front-core"
import { usePickerDismiss } from "../parts/usePickerDismiss"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalSpeedPicker.copy"
import { etaLabel, type WithdrawalSpeed } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"

export function WithdrawalSpeedChecking() {
  return (
    <div className="ww-deposit__fact" aria-busy="true">
      <span>{copy.speed}</span>
      <span className="ww-deposit__pill ww-deposit__pill--label ww-deposit__pill--pending">
        {copy.checking}
      </span>
    </div>
  )
}

export function SpeedCheckingPill() {
  return (
    <span
      className="ww-deposit__pill ww-deposit__pill--label ww-deposit__pill--pending"
      aria-busy="true"
    >
      {copy.checking}
    </span>
  )
}

interface SpeedChoiceProps {
  value: WithdrawalSpeed
  onChange: (speed: WithdrawalSpeed) => void
  faster: FasterWithdrawal
  settled?: boolean
  fasterBlocked?: string
  disabled?: boolean
  afterSeconds?: number
}

export function WithdrawalSpeedPicker(props: SpeedChoiceProps) {
  const labelId = useId()
  return (
    <>
      <div className="ww-deposit__fact">
        <span id={labelId}>{copy.speed}</span>
        <SpeedChoicePill {...props} labelId={labelId} />
      </div>
      {props.settled && <small className="ww-withdraw__fee-note">{copy.settledNote}</small>}
    </>
  )
}

export function SpeedChoicePill({
  value,
  onChange,
  faster,
  settled,
  fasterBlocked,
  disabled,
  afterSeconds = 0,
  labelId,
  label,
}: SpeedChoiceProps & { labelId?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  const listboxId = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tip = `${tokenAmount(formatUnits(faster.proverTip, DEFAULT_DECIMALS))} DAI`
  const options: { id: WithdrawalSpeed; name: string; detail: string; disabled?: boolean }[] = [
    {
      id: "standard",
      name: copy.standard,
      detail: fmt(copy.eta, { eta: etaLabel(faster.standardEtaSeconds + afterSeconds) }),
    },
    {
      id: "faster",
      name: copy.faster,
      detail:
        fasterBlocked ??
        fmt(copy.fasterDetail, { eta: etaLabel(faster.tippedEtaSeconds + afterSeconds), tip }),
      disabled: fasterBlocked !== undefined,
    },
  ]
  const selected = options.find((o) => o.id === (settled ? "faster" : value)) ?? options[0]
  const named = labelId ? { "aria-labelledby": labelId } : { "aria-label": label }

  usePickerDismiss(open, setOpen, anchorRef, triggerRef)

  return (
    <div className="ww-speed-choice" ref={anchorRef}>
      <button
        ref={triggerRef}
        type="button"
        className="zkm-btn-reset ww-deposit__pill ww-deposit__pill--label"
        {...named}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        disabled={settled || disabled}
        onClick={() => setOpen((current) => !current)}
      >
        {selected.name}
        {!settled && <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />}
      </button>
      {open && !settled && !disabled && (
        <div
          id={listboxId}
          className="zkm-menu-surface ww-deposit__picker"
          role="listbox"
          {...named}
        >
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="option"
              className="zkm-btn-reset ww-deposit__picker-row"
              aria-selected={option.id === value}
              disabled={option.disabled}
              onClick={() => {
                onChange(option.id)
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              <span>
                <b>{option.name}</b>
                <small>{option.detail}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
