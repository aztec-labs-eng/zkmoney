import { useCallback, useEffect, useRef, useState } from "react"
import { currentDevicePosture, type DevicePosture } from "../../platform/auth/devicePosture"
import type { PhoneReach } from "../../platform/auth/passkeyCapabilities"
import { PhoneUnreachableError } from "../../platform/auth/passkeyErrors"
import { getAuthService } from "../../platform/auth/useAuthenticator"

/**
 * The moment before a passkey ceremony. Every flow that can end in one awaits the gate its screen
 * owns; on a laptop the gate checks the browser can reach a phone, puts the screen into an
 * "awaiting action" state that renders the phone steps, and resolves on the user's click. A phone
 * resolves at once. Cancel and unmount reject with a cancel, never an error, whether the gate is
 * still probing or already waiting.
 */
export type GateState =
  | { kind: "idle" }
  | { kind: "probing" }
  | { kind: "awaiting-action"; proceed: () => void }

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
  const pending = useRef<{ reject: (err: Error) => void } | undefined>(undefined)
  // Bumped by every cancel: a probe that lands after one belongs to a call that no longer exists.
  const generation = useRef(0)

  const cancel = useCallback(() => {
    generation.current++
    pending.current?.reject(new GateCancelledError())
    pending.current = undefined
    setState(IDLE)
  }, [])

  useEffect(() => cancel, [cancel])

  const gate = useCallback(async () => {
    cancel()
    if (posture() !== "laptop") return
    const mine = generation.current
    setState({ kind: "probing" })
    const reach = await probe()
    if (mine !== generation.current) throw new GateCancelledError()
    if (reach === "no-hybrid" || reach === "below-floor") {
      setState(IDLE)
      throw new PhoneUnreachableError()
    }
    await new Promise<void>((resolve, reject) => {
      pending.current = { reject }
      setState({
        kind: "awaiting-action",
        proceed: () => {
          pending.current = undefined
          setState(IDLE)
          resolve()
        },
      })
    })
  }, [cancel, posture])

  return { gate, state, cancel }
}
