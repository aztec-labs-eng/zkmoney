import { useRef, useState } from "react"
import { CloseButton, Spinner } from "./Modal"

export type LookupState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "found" }
  /** Text that can no longer become an address. */
  | { kind: "invalid" }
  /** The lookup request itself failed; editing or re-pasting the address retries. */
  | { kind: "error" }
  /** The address already claimed its tag (known to this device from signature time). */
  | { kind: "claimed" }

/** Complete EVM address: only then does the truncated display replace the raw input. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

/** Truncated address: muted 0x, bold head and tail, ellipsis in between (0x19E7…Aff2A). */
export function FormattedAddress({ address }: { address: string }) {
  const hex = address.startsWith("0x") ? address.slice(2) : address
  if (hex.length <= 12) {
    return (
      <span className="lcw-addr">
        <span className="lcw-addr__muted">0x</span>
        <b>{hex}</b>
      </span>
    )
  }
  return (
    <span className="lcw-addr">
      <span className="lcw-addr__muted">0x</span>
      <b>{hex.slice(0, 4)}</b>
      <span className="lcw-addr__muted">…</span>
      <b>{hex.slice(-5)}</b>
    </span>
  )
}

export function AddressInput({
  address,
  state,
  onAddress,
  onClear,
}: {
  address: string
  state: LookupState
  onAddress: (address: string) => void
  onClear: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim()) onAddress(text.trim())
      else inputRef.current?.focus()
    } catch {
      inputRef.current?.focus()
    }
  }

  // The raw input stays mounted only while the value is incomplete or being edited; a complete
  // address always shows as the single-line truncated display, and clicking it hands editing back.
  const complete = ADDRESS_RE.test(address)
  const showRaw = !complete || editing

  const inputMod =
    state.kind === "not-found" || state.kind === "error" || state.kind === "invalid"
      ? " lcw-field__input--error"
      : state.kind === "claimed"
      ? " lcw-field__input--claimed"
      : ""

  return (
    <div className="lcw-field">
      <p className="lcw-field__label">Not sure which wallet? Check an address first.</p>
      <div className={"lcw-field__input" + inputMod}>
        {showRaw ? (
          <input
            ref={inputRef}
            className="lcw-field__raw"
            placeholder="Paste an address"
            value={address}
            autoFocus
            // An address is not a credential: these keep password managers from overlaying an
            // autofill icon on it (autoComplete alone is ignored).
            autoComplete="off"
            data-1p-ignore="true"
            data-lpignore="true"
            data-form-type="other"
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onChange={(e) => {
              const value = e.target.value.trim()
              onAddress(value)
              // A completed address swaps to the truncated display right away.
              if (ADDRESS_RE.test(value)) {
                setEditing(false)
                e.currentTarget.blur()
              }
            }}
            spellCheck={false}
          />
        ) : (
          <button className="lcw-field__edit" onClick={() => setEditing(true)} title="Edit address">
            <FormattedAddress address={address} />
          </button>
        )}
        {state.kind === "loading" && <Spinner size={18} />}
        {state.kind === "found" && (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
            <path
              d="M4.5 10.5l3.6 3.6 7.4-8"
              stroke="#56e79d"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        )}
        {/* The Paste button's slot is never left empty: with text in the field a clear (X) or the
            verdict mark stands where it was. */}
        {address && state.kind !== "loading" && state.kind !== "found" && (
          <CloseButton onClick={onClear} className="lcw-field__clear" />
        )}
        {!address && (
          <button className="lcw-field__paste" onClick={paste}>
            Paste
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M11 2H4a2 2 0 0 0-2 2v7h2V4h7V2Zm2 3H7a2 2 0 0 0-2 2v7c0 1.1.9 2 2 2h6a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Z" />
            </svg>
          </button>
        )}
      </div>
      {state.kind === "not-found" && <p className="lcw-field__error">Not eligible</p>}
      {state.kind === "invalid" && <p className="lcw-field__error">Not a valid address</p>}
      {state.kind === "error" && (
        <p className="lcw-field__error">
          Something went wrong checking this address. Edit it or paste again to retry.
        </p>
      )}
      {state.kind === "claimed" && (
        <p className="lcw-field__claimed">This address has already been claimed</p>
      )}
      {state.kind === "found" && (
        <div className="lcw-field__roles">
          <p className="lcw-field__roles-title">Connect this wallet to continue 🎉</p>
          <p className="lcw-field__role">Eligible past zk.money user</p>
        </div>
      )}
    </div>
  )
}
