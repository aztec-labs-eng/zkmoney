/** The registration's detection deps over the page's passkey identity map and onboarding telemetry. */
import type { OxideResumeDeps, Page, ReadonlyStore } from "@obsidion/front-core/headless"
import {
  buildDetectionDeps,
  type DetectionDeps,
  type DetectionStores,
} from "./registrationDetection"

/** The detection deps over the page's passkey identity map and onboarding telemetry. */
export function buildPageDetectionDeps(
  { config, platform }: Pick<Page, "config" | "platform">,
  session: DetectionStores & { device: ReadonlyStore<{ credentialId?: string | null }> },
  extras?: Pick<OxideResumeDeps, "getSignDeps">,
): Promise<DetectionDeps> {
  return buildDetectionDeps(
    session,
    {
      rememberTag: async (tag) => {
        const { credentialId } = session.device.get()
        if (credentialId)
          await platform.identityMap.rememberUsertag(
            session.database,
            config.rpId,
            credentialId,
            tag,
          )
      },
      tagClaimed: (custodyToConfirmedMs) =>
        platform.telemetry.onboardingEvent("onboarding_tag_claimed", {
          custody_to_confirmed_ms: custodyToConfirmedMs,
        }),
    },
    extras,
  )
}
