import { bestEffort } from "@obsidion/core/errors"
import type { PasskeyAttachment } from "../ceremony/passkeyCeremony.js"
import type { DevicePosture } from "./devicePosture.js"
import { UNKNOWN, currentUserAgentInfo, type UserAgentInfo } from "./userAgentInfo.js"

export type PasskeyEnvironment = {
  aaguid: string
  attachment?: PasskeyAttachment | typeof UNKNOWN
  transports?: readonly string[]
  osFamily: UserAgentInfo["osFamily"]
  osVersionReported: string
  browserFamily: UserAgentInfo["browserFamily"]
  browserVersionReported: string
  posture: DevicePosture
}

export type PasskeyEnvironmentEvidence = {
  aaguid?: string
  created?: { attachment?: PasskeyAttachment; transports?: readonly string[] }
  posture: DevicePosture
  userAgent: UserAgentInfo
}

export interface PasskeyEnvironmentStore {
  last(): PasskeyEnvironment | null
  save(record: PasskeyEnvironment): Promise<void>
}

export function buildPasskeyEnvironment(evidence: PasskeyEnvironmentEvidence): PasskeyEnvironment {
  return {
    aaguid: evidence.aaguid ?? UNKNOWN,
    ...(evidence.created
      ? {
          attachment: evidence.created.attachment ?? UNKNOWN,
          transports: evidence.created.transports,
        }
      : {}),
    osFamily: evidence.userAgent.osFamily,
    osVersionReported: evidence.userAgent.osVersionReported,
    browserFamily: evidence.userAgent.browserFamily,
    browserVersionReported: evidence.userAgent.browserVersionReported,
    posture: evidence.posture,
  }
}

export async function recordPasskeyEnvironment(
  input: Omit<PasskeyEnvironmentEvidence, "userAgent">,
  store: PasskeyEnvironmentStore,
): Promise<void> {
  await bestEffort(
    "unknown",
    (async () => {
      const record = buildPasskeyEnvironment({ ...input, userAgent: await currentUserAgentInfo() })
      const previous = input.created ? null : store.last()
      const sameProvider =
        previous !== null &&
        (record.aaguid === UNKNOWN ||
          previous.aaguid === UNKNOWN ||
          record.aaguid === previous.aaguid)
      if (previous && sameProvider) {
        if (previous.attachment !== undefined) record.attachment = previous.attachment
        if (previous.transports !== undefined) record.transports = previous.transports
      }
      await store.save(record)
    })(),
  )
}
