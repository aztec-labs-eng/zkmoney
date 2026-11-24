/**
 * The web's registration glue: the detection deps over its passkey identity map and onboarding
 * analytics, and the hooks that re-render tag surfaces on the session's registrations.
 */
import {
  currentRegistration,
  isTagPresentationPending,
  loadedRegistrations,
  registrationUiState,
  type OxideResumeDeps,
  type PendingRegistrationRecord,
  type RegistrationReads,
  type Session,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  buildDetectionDeps,
  type DetectionDeps,
  type DetectionStores,
} from "@obsidion/wallet-features/engine/registration/registrationDetection"
import type { WebWalletConfig } from "../../config/env"
import { fireOnboardingEvent } from "../../lib/analytics"
import { rememberUsertag } from "../../platform/auth/WebPasskeyIdentityMap"
import { useSession } from "../../session/session"
import { askRules } from "./askRules"

/** The detection deps over the web's passkey identity map and onboarding analytics. */
export function buildWebDetectionDeps(
  config: WebWalletConfig,
  session: DetectionStores & Pick<Session, "device">,
  extras?: Pick<OxideResumeDeps, "getSignDeps">,
): Promise<DetectionDeps> {
  return buildDetectionDeps(
    session,
    {
      rememberTag: async (tag) => {
        const { credentialId } = session.device.get()
        if (credentialId) await rememberUsertag(session.database, config.rpId, credentialId, tag)
      },
      tagClaimed: (custodyToConfirmedMs) =>
        fireOnboardingEvent("onboarding_tag_claimed", {
          custody_to_confirmed_ms: custodyToConfirmedMs,
        }),
    },
    extras,
  )
}

/** What a registration broadcast's rebuild reads from this build: its asks, and its detection deps. */
export const registrationRebuildFront = (
  config: WebWalletConfig,
  session: DetectionStores & Pick<Session, "device">,
) => ({ askRules, detectionDeps: () => buildWebDetectionDeps(config, session) })

/** Re-renders on the records of the session the view runs in, and reads them. */
function useRegistrationReads(): RegistrationReads {
  const session = useSession()
  useStore(session.registrations.view)
  return session.registrations
}

/** Render-level gate for home/deposit tag surfaces; also gates DepositScreen's mount effects. */
export function useTagPresentationPending(): boolean {
  const registrations = useRegistrationReads()
  return isTagPresentationPending(registrations, useStore(useSession().identity).value)
}

/**
 * True once the open record is past the silent-retry bounds. Background ticks are detection-only
 * from here, so the claiming copy must stop reading as "any moment now" and steer to the pending
 * step's manual retry.
 */
export function useRegistrationEscalated(): boolean {
  const registrations = useRegistrationReads()
  const { wallClock } = useSession().page
  const now = useStore(wallClock)
  return (
    registrationUiState(currentRegistration(loadedRegistrations(registrations)), now) ===
    "escalated"
  )
}

/**
 * True for an open record whose address the relayer never heard about and whose background driver
 * has stopped re-sending it. Only the pending step's forced retry publishes it now, so no surface
 * may ask for a deposit at it: money sent there is not swept until the claim is published.
 */
export function useRegistrationPublishStalled(record: PendingRegistrationRecord | null): boolean {
  const escalated = useRegistrationEscalated()
  return record !== null && !record.broadcast && escalated
}
