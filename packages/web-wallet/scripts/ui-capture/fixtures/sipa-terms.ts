import * as actual from "@obsidion/sdk"
import { fixtureState } from "./control"
import { captureSipaPortalTerms } from "./processing-origin"
export * from "@obsidion/sdk"

export const readSipaPortalTerms: typeof actual.readSipaPortalTerms = (client, route) =>
  fixtureState() ? captureSipaPortalTerms() : actual.readSipaPortalTerms(client, route)
