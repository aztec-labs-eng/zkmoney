import { useMemo } from "react"
import { NO_SERVICE, serviceStatus } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { CardCommands } from "./cardCommands"
import type { CardContext } from "./cardContext"
import type { CardFeature } from "./cardFeature"

/** The card's context and commands for a screen, or undefined until the context is built. */
export function useCardContext(
  card: CardFeature | null,
): { context: CardContext; commands: CardCommands } | undefined {
  const state = useStore(card?.context ?? NO_SERVICE)
  return useMemo(
    () =>
      card && state.status === "ready"
        ? { context: state.value, commands: card.commands }
        : undefined,
    [card, state],
  )
}

/** Whether the context is building, built or failed; `unconfigured` when the build has no card. */
export function useCardStatus(
  card: CardFeature | null,
): "unconfigured" | "loading" | "ready" | "failed" {
  const status = useStore(card?.context ?? NO_SERVICE, serviceStatus)
  return card ? status : "unconfigured"
}
