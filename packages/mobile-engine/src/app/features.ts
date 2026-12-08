// The features document the page boots with.
import {
  loadWalletFeatures,
  type Features,
  type LoadWalletFeaturesInput,
} from "@obsidion/config-client"

/** How long the boot waits for the features document. */
export const FEATURES_TIMEOUT_MS = 5_000

/** The features the page runs with, and whether it could not tell which the profile names. */
export interface BootFeatures {
  features: Features
  /**
   * The document's store could not be reached, so whether the profile names a bridge is unknown.
   * A deposit then names no wallet until its funding is read: a bridge's relayer may have sent it.
   */
  unread: boolean
}

/**
 * The features document beside the profile, read as the web reads it. The app bakes no copy, so a
 * failed read turns every feature off, and the boot goes on.
 */
export async function bootFeatures(
  input: Omit<LoadWalletFeaturesInput, "baked" | "forceBaked">,
  warn: (message: string) => void,
): Promise<BootFeatures> {
  try {
    const { features, issue, rejected } = await loadWalletFeatures({
      timeoutMs: FEATURES_TIMEOUT_MS,
      ...input,
    })
    if (issue) warn(`features document not read (${issue.code}): every feature is off`)
    for (const { id, reason } of rejected) warn(`feature ${id} is off: ${reason}`)
    return { features, unread: issue?.code === "UNREACHABLE" }
  } catch (e) {
    warn(`features document not read, every feature is off: ${String(e)}`)
    return { features: {}, unread: true }
  }
}
