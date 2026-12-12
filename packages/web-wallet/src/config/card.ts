import { parseCardConfig } from "@obsidion/wallet-features/card/cardConfig"

/**
 * The card section's deployment (`VITE_CARD_CONFIG`, one JSON text). A build with none has no card
 * tab and no card route; a build with a config that does not parse has none either, and says why
 * in the console.
 */
export const cardConfig = (() => {
  const parsed = parseCardConfig(import.meta.env.VITE_CARD_CONFIG as string | undefined)
  if (!parsed.ok && parsed.reason !== "unset") {
    console.error(`[card] VITE_CARD_CONFIG is unusable: ${parsed.reason}`)
  }
  return parsed.ok ? parsed.config : undefined
})()

export const cardEnabled = cardConfig !== undefined
