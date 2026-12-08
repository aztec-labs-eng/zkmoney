import * as actual from "@zkmoney/sdk"
import { fixtureState } from "./control"
import { captureSipaPortalTerms } from "./processing-origin"
export * from "@zkmoney/sdk"

/** The recorded SIPA's terms from the capture source the processing observer reads; the real read otherwise. */
export const readSipaPortalTerms: typeof actual.readSipaPortalTerms = (client, route) =>
  fixtureState() ? captureSipaPortalTerms() : actual.readSipaPortalTerms(client, route)
