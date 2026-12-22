import {
  type DevicePosture,
  type OsFamily,
  currentDevicePosture,
  currentUserAgentInfoSync,
  isPhysicalOnly,
  providerSlugFor,
} from "@obsidion/passkey-web"
import { bestEffortSync } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { fmt } from "@obsidion/wallet-features/fmt"
import {
  HINT_SHOWINGS,
  openPasskeyHintFlow,
} from "@obsidion/wallet-features/flows/identity/passkeyHintFlow"
import copy from "@obsidion/wallet-features/identity/LocalPasskeyHint/LocalPasskeyHint.copy"
import { type AnswerRecord, answerRecordFor } from "../../../platform/auth/WebPasskeyIdentityMap"
import { countHintShowing, savePrefs, type DeviceState } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import { useScreenFlow } from "../../parts/useScreenFlow"
import styles from "./LocalPasskeyHint.module.css"

type Readers = {
  posture: () => DevicePosture
  shown: () => number
  record: () => AnswerRecord | undefined
  osFamily: () => OsFamily
}

export const liveHintReaders = ({
  credentialId,
  passkeyMap,
  localPasskeyHintShown,
}: DeviceState): Readers => ({
  posture: currentDevicePosture,
  shown: () => localPasskeyHintShown,
  record: () => (credentialId ? answerRecordFor(passkeyMap, credentialId) : undefined),
  osFamily: () => currentUserAgentInfoSync().osFamily,
})

export function localPasskeyHintApplies(read: Readers): boolean {
  if (read.posture() !== "laptop" || read.shown() >= HINT_SHOWINGS) return false
  const record = read.record()
  if (record?.answered !== "remote") return false
  if (record.inferredTransports || (record.transports && isPhysicalOnly(record.transports))) {
    return false
  }
  return !(providerSlugFor(record.prfAaguid) === "icloud_keychain" && read.osFamily() !== "macos")
}

export function LocalPasskeyHint() {
  const { database, device, page } = useSession()
  const flow = useScreenFlow(
    {
      progress: page.prover.progress,
      countShowing: () => countHintShowing(database, HINT_SHOWINGS),
      saveDismissed: () => savePrefs(database, { localPasskeyHintShown: String(HINT_SHOWINGS) }),
    },
    (latest) =>
      openPasskeyHintFlow(
        bestEffortSync(
          "invariant",
          () => localPasskeyHintApplies(liveHintReaders(device.get())),
          false,
        ),
        latest,
      ),
  )
  if (!useStore(flow.show)) return null
  const passkey = currentUserAgentInfoSync().osFamily === "macos" ? copy.touchId : copy.savedHere
  return (
    <span className="ww-pay__hint">
      {fmt(copy.line, { passkey })}{" "}
      <button type="button" className={`zkm-btn-reset ${styles.dismiss}`} onClick={flow.dismiss}>
        {copy.dismiss}
      </button>
    </span>
  )
}
