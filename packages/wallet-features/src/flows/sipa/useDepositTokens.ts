import type { SipaIntentName } from "@obsidion/core/oxide"
import type { DepositTokens } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

/** A component's read of the accepted tokens. */
export interface DepositTokensRead {
  /** Undefined until read. */
  tokens?: DepositTokens
  /** The last read failed and none has landed since. A failed read is retried while shown. */
  failed: boolean
  /** Reads again now. */
  retry: () => void
}

/** The page's read of the accepted tokens for a component, with its loading and failure states. */
export function useDepositTokensRead(intent: SipaIntentName = "deposit"): DepositTokensRead {
  const read = useSession().page.depositTokens(intent)
  const state = useStore(read)
  return {
    tokens: state.status === "ready" ? state.value : undefined,
    failed: state.status === "failed",
    retry: read.refresh,
  }
}

/** The accepted tokens for a component; undefined until read. A failed read is retried while shown. */
export function useDepositTokens(intent: SipaIntentName = "deposit"): DepositTokens | undefined {
  return useDepositTokensRead(intent).tokens
}
