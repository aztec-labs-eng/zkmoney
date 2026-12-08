// The features document the page boots with.
import {
  featuresUrlOf,
  fetchFeaturesDocument,
  type Features,
  type ProfileNetwork,
} from "@obsidion/config-client"

/**
 * The features document beside the profile, as the web wallet reads it. The app bakes no copy, so a
 * failed read turns every feature off and the boot goes on.
 */
export async function readFeatures(
  profileUrl: string,
  expected: { profileId: string; network: ProfileNetwork },
  warn: (message: string) => void,
  fetchImpl?: typeof fetch,
): Promise<Features> {
  const url = featuresUrlOf(profileUrl)
  if (!url) {
    warn(`no features document beside ${profileUrl}: every feature is off`)
    return {}
  }
  try {
    const { features, rejected } = await fetchFeaturesDocument(url, { expected, fetchImpl })
    for (const { id, reason } of rejected) warn(`feature ${id} is off: ${reason}`)
    return features
  } catch (e) {
    warn(`features document not read, every feature is off: ${String(e)}`)
    return {}
  }
}
