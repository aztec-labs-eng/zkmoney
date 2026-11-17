import type { EngineFailure } from "@obsidion/mobile-engine/protocol"

export interface FailureCopy {
  /** By `WalletError` code. */
  byCode: Record<string, string>
  fallback: string
}

/** A failure in the app's words. A passkey refusal brings the wallet's own, shown as they are. */
export const failureWords = ({ code, refusal }: EngineFailure, copy: FailureCopy) =>
  refusal?.message ?? copy.byCode[code] ?? copy.fallback

/** For a development build. A refusal's detail repeats its words, so its name stands in. */
export const debugText = ({ code, detail, refusal }: EngineFailure) =>
  refusal ? refusal.name : detail ? `${code}: ${detail}` : code
