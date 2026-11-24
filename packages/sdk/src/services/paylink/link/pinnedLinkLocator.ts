import { pinnedLinkLocatorArtifact } from "@obsidion/contracts/link-locator"
import { type LinkLocatorClasses, locatorInstance } from "./linkPayloads.js"

/**
 * The pinned locator class alone, for a reader with no contract service, such as a browser with no
 * account or the donation card. Its class is the bundled one, so it finds the same logs.
 */
export const pinnedLinkLocator: LinkLocatorClasses = {
  getArtifactForClass: () => pinnedLinkLocatorArtifact(),
  getKnownClassIds: async () => {
    const instance = await locatorInstance(await pinnedLinkLocatorArtifact())
    return [instance.currentContractClassId.toString().toLowerCase()]
  },
}
