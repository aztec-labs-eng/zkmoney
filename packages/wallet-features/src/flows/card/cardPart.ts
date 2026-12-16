import { cardCommands, type CardCommands } from "./cardCommands"
import { openCard, type CardArtifactSource, type CardFeature, type CardHost } from "./openCard"

/** The session's card part: the card engine and its commands. */
export interface CardPart extends CardFeature {
  commands: CardCommands
}

export function openCardPart(host: CardHost, artifact: CardArtifactSource | undefined): CardPart {
  const feature = openCard(host, artifact)
  return { ...feature, commands: cardCommands(feature) }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    card: CardPart
  }
}
