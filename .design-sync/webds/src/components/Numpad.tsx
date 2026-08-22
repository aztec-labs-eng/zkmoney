import { Icon } from "./Icon"

const LETTERS: Record<string, string> = {
  "2": "ABC",
  "3": "DEF",
  "4": "GHI",
  "5": "JKL",
  "6": "MNO",
  "7": "PQRS",
  "8": "TUV",
  "9": "WXYZ",
}

export interface NumpadProps {
  /** Current amount string (e.g. "12.5"). */
  value: string
  onChange?: (value: string) => void
  maxDecimals?: number
  maxDigits?: number
  className?: string
}

/** 4x3 amount-entry numpad (digits, decimal, backspace) matching the phone-keypad layout. */
export function Numpad({ value, onChange, maxDecimals = 2, maxDigits = 10, className }: NumpadProps) {
  const press = (key: string) => {
    if (!onChange) return
    if (key === "backspace") {
      onChange(value.length <= 1 ? "0" : value.slice(0, -1))
      return
    }
    if (key === ".") {
      if (!value.includes(".")) onChange(value === "" ? "0." : `${value}.`)
      return
    }
    let next = value === "0" ? key : value + key
    const frac = next.split(".")[1]
    if (frac && frac.length > maxDecimals) return
    if (next.replace(".", "").length > maxDigits) return
    onChange(next)
  }
  const digitKey = (d: string) => (
    <button key={d} type="button" className="zkm-btn-reset zkm-numpad__key" onClick={() => press(d)}>
      <span className="zkm-numpad__digit">{d}</span>
      {LETTERS[d] && <span className="zkm-numpad__letters">{LETTERS[d]}</span>}
    </button>
  )
  return (
    <div className={["zkm-numpad", className].filter(Boolean).join(" ")}>
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digitKey)}
      <button type="button" className="zkm-btn-reset zkm-numpad__key" onClick={() => press(".")}>
        <span className="zkm-numpad__digit">,</span>
      </button>
      {digitKey("0")}
      <button type="button" className="zkm-btn-reset zkm-numpad__key" onClick={() => press("backspace")} aria-label="Delete">
        <Icon name="backspace" size={22} color="#fff" />
      </button>
    </div>
  )
}

/** "0"/"" → "0.00"; preserves a trailing "." while typing; integers render without decimals. */
export function formatDisplayAmount(raw: string): string {
  const v = raw.replace(",", ".")
  if (v === "" || v === "0") return "0.00"
  if (v.endsWith(".")) return v
  return v
}
