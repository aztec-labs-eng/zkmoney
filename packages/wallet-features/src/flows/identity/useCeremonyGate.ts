import type { PasskeyTypes } from "@obsidion/core/types"
import type { PasskeyPolicy, ReadonlyStore } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useCallback, useEffect, useState } from "react"
import { openCeremonyGate, type CeremonyGate, type GateAuth, type GateState } from "./ceremonyGate"

/** What a gate reads of the session: its auth's probes, the device's refusals and the page's passkey policy. */
export interface GateSession<P extends PasskeyTypes = PasskeyTypes> {
  auth: GateAuth<P>
  device: ReadonlyStore<{ localRefusals: number }>
  page: { platform: { passkey: PasskeyPolicy<P> } }
}

/**
 * The ceremony gate of the screen that calls it, from its mount to its unmount, over `session`.
 * `holdsSignIn: false` is for a screen whose own buttons are the tap before a sign-in's
 * first prompt.
 */
export function useCeremonyGate<P extends PasskeyTypes>(
  { auth, device, page }: GateSession<P>,
  { holdsSignIn = true }: { holdsSignIn?: boolean } = {},
): {
  gate: CeremonyGate<P>
  state: GateState<P>
  /** The user's cancel: the held sheet goes, and so does the attempt behind it. */
  cancel: () => void
  /** The sheet goes — the screen is moving on — but an attempt past its prompt runs on. */
  dismiss: () => void
} {
  const { passkey } = page.platform
  const [machine] = useState(() => openCeremonyGate(passkey))
  const state = useStore(machine.state)

  // eslint-disable-next-line local/effect-hook -- ZKM-1944
  useEffect(() => {
    machine.mount()
    return machine.unmount
  }, [machine])

  const gate = useCallback<CeremonyGate<P>>(
    (options) =>
      machine.gate(options, {
        auth,
        refusals: () => device.get().localRefusals,
        onLaptop: () => passkey.onLaptop(),
        holdsSignIn,
      }),
    [machine, auth, device, passkey, holdsSignIn],
  )

  return { gate, state, cancel: machine.cancel, dismiss: machine.dismiss }
}
