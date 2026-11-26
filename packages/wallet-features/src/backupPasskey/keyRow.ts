import type { KeyProvider, KeyRole } from "@obsidion/front-core/headless"
import copy from "./keyRow.copy"

/** A passkey's role on the account, by front-core's `AccountKeyRow.role`. */
export const KEY_ROLE_LABEL = copy.role satisfies Record<KeyRole, string>

/** The manager a key's row names, where this browser recorded one. */
export const keyProviderName = (provider: KeyProvider | undefined): string | undefined =>
  provider && (provider.kind === "named" ? provider.name : copy.securityKey)
