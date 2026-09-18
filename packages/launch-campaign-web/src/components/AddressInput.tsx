import { useRef, useState } from "react"
import { CloseButton, Spinner } from "./Modal"

export type LookupState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "found" }
  /** Committed text that isn't an address at all (paste, blur or Enter). */
  | { kind: "invalid" }
  /** The lookup request itself failed; editing or re-pasting the address retries. */
  | { kind: "error" }
  /** Residual state after dismissing the already-claimed modal; never a lookup result. */
  | { kind: "claimed" }

/** Truncated address: muted 0x, bold head and tail, ellipsis in between (0x4a88…a6A9f). */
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
  onCommit,
}: {
  address: string
  state: LookupState
  onAddress: (address: string) => void
  onClear: () => void
  /** Paste, blur and Enter each ask the owner to render a verdict for what's in the field. */
  onCommit: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim()) {
        onAddress(text.trim())
        onCommit()
      } else inputRef.current?.focus()
    } catch {
      inputRef.current?.focus()
    }
  }

  // The raw input stays mounted while empty or focused; the truncated display takes over on blur
  // and hands editing back on click. The claimed residual state is clear-only (ULT-563).
  const showRaw = !address || editing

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
            onFocus={() => setEditing(true)}
            onBlur={() => {
              setEditing(false)
              onCommit()
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onCommit()
                e.currentTarget.blur()
              }
            }}
            onChange={(e) => onAddress(e.target.value.trim())}
            spellCheck={false}
          />
        ) : state.kind === "claimed" ? (
          <FormattedAddress address={address} />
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
