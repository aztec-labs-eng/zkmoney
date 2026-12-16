/**
 * The card tab's build settings. The tab is off until the build names a Card API. This file holds no card code, so
 * the shell can read it at boot and the card package still loads only when the user opens the tab (NFR 39).
 */
export interface CardEnv {
  apiUrl: string
  /** The fake Rain sandbox origin. Set only on local and dev targets. */
  sandboxUrl?: string
  /** The fake provider's key for its sandbox API. */
  sandboxKey?: string
  /** The program's fixed addresses and constants, as the Card System publishes them. */
  program: ProgramText
}

/** The program as text: addresses as 0x hex, amounts as decimal strings. */
export interface ProgramText {
  token: string
  registry: string
  pca: string
  unitsPerCent: string
  maxTransferUnits: string
  cardSystemSender?: string
}

type Env = Record<string, string | undefined>

const PROGRAM_KEYS = ["token", "registry", "pca", "unitsPerCent", "maxTransferUnits"] as const

/** Reads the card settings, or undefined when the build has none or a bad one. */
export function readCardEnv(env: Env = import.meta.env): CardEnv | undefined {
  const apiUrl = env.VITE_CARD_API_URL?.replace(/\/+$/, "")
  const raw = env.VITE_CARD_PROGRAM
  if (!apiUrl || !raw) return undefined
  let program: ProgramText
  try {
    program = JSON.parse(raw) as ProgramText
  } catch {
    return undefined
  }
  if (!PROGRAM_KEYS.every((key) => typeof program[key] === "string")) return undefined
  const sandboxUrl = env.VITE_CARD_SANDBOX_URL?.replace(/\/+$/, "")
  const sandboxKey = env.VITE_CARD_SANDBOX_KEY
  return {
    apiUrl,
    ...(sandboxUrl ? { sandboxUrl } : {}),
    ...(sandboxKey ? { sandboxKey } : {}),
    program,
  }
}

export const isCardConfigured = (env?: Env): boolean => readCardEnv(env) !== undefined
