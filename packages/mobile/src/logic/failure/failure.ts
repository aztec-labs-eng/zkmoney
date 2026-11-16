import type { EngineFailure } from "@obsidion/mobile-engine/protocol"

export interface FailureCopy {
  /** By `WalletError` code, for a failure the app makes itself, which carries no words. */
  byCode: Record<string, string>
  fallback: string
}

/**
 * A failure in words: a passkey refusal's own, else the page's from the wallet's error catalog,
 * else the app's for a failure it made itself.
 */
export const failureWords = ({ code, message, refusal }: EngineFailure, copy: FailureCopy) =>
  refusal?.message ?? message ?? copy.byCode[code] ?? copy.fallback

/** For a development build. A refusal's detail repeats its words, so its name stands in. */
export const debugText = ({ code, detail, refusal }: EngineFailure) =>
  refusal ? refusal.name : detail ? `${code}: ${detail}` : code
