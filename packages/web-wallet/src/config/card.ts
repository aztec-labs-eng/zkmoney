import { bestEffortSync } from "@obsidion/core/errors"
import { parseCardConfig, type CardConfig } from "@obsidion/front-core"

/**
 * The card program this build talks to (`VITE_CARD_CONFIG`, JSON: see `parseCardConfig`). A build
 * without it, or with a value that does not parse, shows no card.
 */
export function bootCard(
  raw: string | undefined = import.meta.env.VITE_CARD_CONFIG,
): { config: CardConfig; fetch: typeof fetch } | undefined {
  if (!raw) return undefined
  const config = bestEffortSync("card.notConfigured", () => parseCardConfig(raw), undefined)
  return config && { config, fetch: (input, init) => globalThis.fetch(input, init) }
}
