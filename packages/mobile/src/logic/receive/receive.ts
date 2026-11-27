import type { EngineDeposit } from "@obsidion/mobile-engine/protocol"

/**
 * The build offers Add funds' Connect wallet path. Off unless `EXPO_PUBLIC_CONNECT_WALLET=true` at
 * build time, and then Add funds offers the deposit address alone.
 */
export const CONNECT_WALLET = process.env.EXPO_PUBLIC_CONNECT_WALLET === "true"

/** What the deposit address page shows. Before the first copy, the address to copy. */
export type DepositView = "copy" | EngineDeposit["stage"]

export function depositView(copied: boolean, deposit: EngineDeposit | undefined): DepositView {
  const stage = deposit?.stage ?? "waiting"
  return stage === "waiting" && !copied ? "copy" : stage
}
