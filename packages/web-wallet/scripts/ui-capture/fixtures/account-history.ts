import { WalletError } from "@obsidion/front-core"
import { isDemoMode } from "../../../src/dev/demoFlag"
import * as actual from "@obsidion/wallet-features/engine/backupPasskey/accountHistory"
export * from "@obsidion/wallet-features/engine/backupPasskey/accountHistory"

const EARLIER = `0x${"0a".repeat(32)}`
const CENT = 10n ** 16n

const STATUSES = {
  moving: { kind: "moving", rows: [{ kind: "main", state: "confirming" }] },
  left: {
    kind: "found",
    held: [{ kind: "main", token: EARLIER, amount: 1234n * CENT, dust: CENT }],
    action: "continue",
    rows: [{ kind: "main", state: "partial" }],
  },
  moved: { kind: "moved" },
} as const satisfies Record<string, actual.CheckStatus>

/** `?previousFixture=<state>`: Settings and the bell read the earlier address's move in that state. */
export const selectAccountHistory: typeof actual.selectAccountHistory = (...args) => {
  const name = isDemoMode() ? new URLSearchParams(location.search).get("previousFixture") : null
  if (name === null) return actual.selectAccountHistory(...args)
  if (!Object.hasOwn(STATUSES, name))
    throw new WalletError("invariant", `Unknown previous fixture: ${name}`)
  return { kind: "rotation", earlier: EARLIER, status: STATUSES[name as keyof typeof STATUSES] }
}
