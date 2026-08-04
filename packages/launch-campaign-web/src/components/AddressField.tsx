import { Icon, Spinner } from "@obsidion/web-ds"
import { VERIFY_SHARED } from "../copy"
import { truncateAddress } from "../lib/address"
import { ROLES_BY_PRIORITY, type RoleId } from "../mocks"
import { roleTag } from "./roles"

/**
 * What the field is currently reporting. `claimed` is a residual state: it only appears after
 * the blocking already-claimed modal has been dismissed, never as a lookup result.
 */
export type AddressFieldStatus =
  | { kind: "empty" }
  | { kind: "loading" }
  | { kind: "notFound" }
  | { kind: "found"; roles: readonly RoleId[] }
  | { kind: "claimed" }

export interface AddressFieldProps {
  value: string
  onChange: (value: string) => void
  /** Wipes the field back to empty, allowing a fresh lookup. */
  onClear: () => void
  status: AddressFieldStatus
}

/** Formats an address as `0x` **4a888** `F23d...0E3d` **a6A9f** — no brackets, de-emphasised prefix. */
export function TruncatedAddress({ address }: { address: string }) {
  const parts = truncateAddress(address)
  if (!parts) return <span className="lc-address__text">{address}</span>
  return (
    <span className="lc-address__text">
      <span className="lc-address__prefix">{parts.prefix}</span>
      <span className="lc-address__strong">{parts.leadHighlight}</span>
      {parts.lead}
      {"..."}
      {parts.tail}
      <span className="lc-address__strong">{parts.tailHighlight}</span>
    </span>
  )
}

/**
 * The address lookup field shared by both verify flows. Pasting a complete address triggers the
 * lookup, so there is no submit control.
 */
export function AddressField({ value, onChange, onClear, status }: AddressFieldProps) {
  const filled = value.trim().length > 0
  const paste = async () => {
    try {
      onChange(await navigator.clipboard.readText())
    } catch {
      // Clipboard read denied. The user can still type or use the OS paste shortcut.
    }
  }

  return (
    <div className={`lc-address lc-address--${status.kind}`}>
      <label className="lc-address__label" htmlFor="lc-address-input">
        {filled ? VERIFY_SHARED.addressLabelFilled : VERIFY_SHARED.addressLabelEmpty}
      </label>

      <div className="lc-address__box">
        {/* The truncated overlay is what the user reads; the input stays present and focusable
            underneath so typing, selection and paste keep working. */}
        {filled && (
          <span className="lc-address__display" aria-hidden="true">
            <TruncatedAddress address={value.trim()} />
          </span>
        )}
        <input
          id="lc-address-input"
          className={`lc-address__input${filled ? " lc-address__input--hidden" : ""}`}
          value={value}
          placeholder={VERIFY_SHARED.addressPlaceholder}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
        <AddressFieldAffordance status={status} filled={filled} onClear={onClear} onPaste={paste} />
      </div>

      <AddressFieldMessage status={status} />
    </div>
  )
}

function AddressFieldAffordance({
  status,
  filled,
  onClear,
  onPaste,
}: {
  status: AddressFieldStatus
  filled: boolean
  onClear: () => void
  onPaste: () => void
}) {
  if (status.kind === "loading") return <Spinner size={12} />
  if (status.kind === "found")
    return <Icon name="check" size={12} color="var(--accent-green)" strokeWidth={2.6} />
  if (!filled)
    return (
      <button type="button" className="lc-address__paste" onClick={onPaste}>
        {VERIFY_SHARED.paste}
        <Icon name="chevron-right" size={9} />
      </button>
    )
  return (
    <button
      type="button"
      className="lc-address__clear"
      onClick={onClear}
      aria-label="Clear address"
    >
      <Icon name="x" size={9} />
    </button>
  )
}

function AddressFieldMessage({ status }: { status: AddressFieldStatus }) {
  if (status.kind === "notFound")
    return <p className="lc-address__error">{VERIFY_SHARED.roleNotFound}</p>
  if (status.kind === "claimed")
    return <p className="lc-address__warning">{VERIFY_SHARED.addressClaimed}</p>
  if (status.kind !== "found") return null

  const roles = ROLES_BY_PRIORITY.filter((role) => status.roles.includes(role))
  return (
    <div className="lc-roles">
      <p className="lc-roles__headline">
        {roles.length > 1 ? VERIFY_SHARED.twoRolesFound : VERIFY_SHARED.oneRoleFound}
      </p>
      {roles.map((role) => (
        <p key={role} className="lc-roles__tag">
          {roleTag(role)}
        </p>
      ))}
    </div>
  )
}
