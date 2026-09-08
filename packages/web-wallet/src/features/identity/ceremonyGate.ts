import { useCallback, useEffect, useRef, useState } from "react"
import {
  type DevicePosture,
  type PasskeyHint,
  type PhoneReach,
  PhoneUnreachableError,
  currentDevicePosture,
  mayStartLaptopCeremony,
} from "@obsidion/passkey-web"
import { getAuthService } from "../../platform/auth/useAuthenticator"

/**
 * The moment before a passkey ceremony. Every flow that can end in one awaits the gate its screen
 * owns; on a laptop the gate checks the browser can reach a phone, puts the screen into an
 * "awaiting action" state that renders the phone steps, and resolves on the route the user picks,
 * which it hands to the auth service for the ceremony that follows. A phone resolves at once and
 * picks nothing: its own passkey is the only route the policy accepts there. Cancel and unmount
 * reject with a cancel, never an error, whether the gate is still probing or already waiting.
 */
export type GateState =
  | { kind: "idle" }
  | { kind: "probing" }
  /**
   * `reach` is what the browser said about reaching another device, so the steps can name one.
   * `proceed` takes the route the user picked where there was one to pick: a creation asks for a
   * cross-device authenticator, so naming the route opens the sheet on it. An assertion offers no
   * choice and passes none — the browser weighs a hint against what it can already reach — and the
   * gate is then only the moment before the sheet, which is worth having on its own.
   */
  | { kind: "awaiting-action"; proceed: (hint?: PasskeyHint) => void; reach: PhoneReach }

export type CeremonyGate = () => Promise<void>

export class GateCancelledError extends Error {
  constructor() {
    super("The passkey step was cancelled before it started.")
    this.name = "GateCancelledError"
  }
}

export function isGateCancelled(err: unknown): boolean {
  return err instanceof Error && err.name === "GateCancelledError"
}

const IDLE: GateState = { kind: "idle" }

/** One gate() call; `reject` points at whatever the call is currently waiting on. */
type Attempt = { reject: (err: Error) => void }

async function probe(): Promise<PhoneReach> {
  try {
    return (await getAuthService().probePhoneReach()) ?? "unknown"
  } catch {
    return "unknown"
  }
}

export function useCeremonyGate(posture: () => DevicePosture = currentDevicePosture): {
  gate: CeremonyGate
  state: GateState
  cancel: () => void
} {
  const [state, setState] = useState<GateState>(IDLE)
  const pending = useRef<Attempt | undefined>(undefined)

  const cancel = useCallback(() => {
    pending.current?.reject(new GateCancelledError())
    pending.current = undefined
    setState(IDLE)
  }, [])

  useEffect(() => cancel, [cancel])

  const gate = useCallback(async () => {
    cancel()
    if (posture() !== "laptop") return
    // The attempt is registered before the probe, so a cancel during a probe that never settles
    // still ends the call at once.
    const attempt: Attempt = { reject: () => {} }
    const cancelled = new Promise<never>((_, reject) => (attempt.reject = reject))
    pending.current = attempt
    setState({ kind: "probing" })
    const reach = await Promise.race([probe(), cancelled])
    if (pending.current !== attempt) throw new GateCancelledError()
    if (!mayStartLaptopCeremony(reach)) {
      pending.current = undefined
      setState(IDLE)
      throw new PhoneUnreachableError()
    }
    await new Promise<void>((resolve, reject) => {
      attempt.reject = reject
      setState({
        kind: "awaiting-action",
        reach,
        proceed: (hint) => {
          // A button from an earlier render must not release a later call's waiter.
          if (pending.current !== attempt) return
          pending.current = undefined
          if (hint) getAuthService().useLaptopRoute([hint])
          setState(IDLE)
          resolve()
        },
      })
    })
  }, [cancel, posture])

  return { gate, state, cancel }
}
