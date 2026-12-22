import type { SipaIntentName } from "@obsidion/core/oxide"
import type { DepositTokens, QueryEntry } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

type TokensSession = { page: { depositTokens(intent: SipaIntentName): QueryEntry<DepositTokens> } }

export interface DepositTokensRead {
  tokens?: DepositTokens
  failed: boolean
  retry: () => void
}

export function useDepositTokensRead(
  { page }: TokensSession,
  intent: SipaIntentName = "deposit",
): DepositTokensRead {
  const read = page.depositTokens(intent)
  const state = useStore(read)
  return {
    tokens: state.status === "ready" ? state.value : undefined,
    failed: state.status === "failed",
    retry: read.refresh,
  }
}

export function useDepositTokens(
  session: TokensSession,
  intent: SipaIntentName = "deposit",
): DepositTokens | undefined {
  return useDepositTokensRead(session, intent).tokens
}
