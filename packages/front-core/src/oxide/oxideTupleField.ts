import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "../engine/errors"

/**
 * Read a manifest field a rail cannot run without — a thin manifest fails
 * here, naming the field, instead of as a TypeError deep in the flow.
 */
export function requireTupleField<K extends keyof OxideEnvTuple>(
  tuple: OxideEnvTuple,
  field: K,
): NonNullable<OxideEnvTuple[K]> {
  const value = tuple[field]
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    throw new WalletError("config.invalid", `oxide manifest lacks ${String(field)}`)
  }
  return value
}
