import { useCallback, useEffect, useState } from "react"
import { useStore } from "@obsidion/front-core/react"
import { currentDevicePosture, type DevicePosture } from "@obsidion/passkey-web"
import { useSession } from "../../session/session"
import {
  openCeremonyGate,
  type CeremonyGate,
  type GateState,
} from "@obsidion/wallet-features/engine/identity/ceremonyGate"
import type { BrowserPasskey } from "../../platform/browserPlatform"

/**
 * The ceremony gate of the screen that calls it, from its mount to its unmount, over the open
 * session. `holdsSignIn: false` is for a screen whose own buttons are the tap before a sign-in's
 * first prompt.
 */
export function useCeremonyGate(
  posture: () => DevicePosture = currentDevicePosture,
  { holdsSignIn = true }: { holdsSignIn?: boolean } = {},
): {
  gate: CeremonyGate<BrowserPasskey>
  state: GateState<BrowserPasskey>
  /** The user's cancel: the held sheet goes, and so does the attempt behind it. */
  cancel: () => void
  /** The sheet goes — the screen is moving on — but an attempt past its prompt runs on. */
  dismiss: () => void
} {
  const { auth, device, page } = useSession()
  const [machine] = useState(() => openCeremonyGate(page.platform.passkey))
  const state = useStore(machine.state)

  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    machine.mount()
    return machine.unmount
  }, [machine])

  const gate = useCallback<CeremonyGate<BrowserPasskey>>(
    (options) =>
      machine.gate(options, {
        auth,
        refusals: () => device.get().localRefusals,
        onLaptop: () => posture() === "laptop",
        holdsSignIn,
      }),
    [machine, auth, device, posture, holdsSignIn],
  )

  return { gate, state, cancel: machine.cancel, dismiss: machine.dismiss }
}
