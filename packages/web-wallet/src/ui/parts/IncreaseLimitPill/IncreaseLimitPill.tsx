import {
  selectCredentialAction,
  type CredentialStanding,
} from "@obsidion/wallet-features/verified/credential"
import copy from "./IncreaseLimitPill.copy"

/**
 * Opens the verify sheet from beside a limit. It shows while the credential asks for a scan, a first
 * one or a new one before it ends, and nothing otherwise.
 */
export function IncreaseLimitPill({
  standing,
  onClick,
}: {
  standing: CredentialStanding | undefined
  onClick: () => void
}) {
  const action = standing && selectCredentialAction(standing)
  if (!action) return null
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-deposit-sheet__check"
      data-testid="increase-limit"
      onClick={onClick}
    >
      {copy[action]}
    </button>
  )
}
