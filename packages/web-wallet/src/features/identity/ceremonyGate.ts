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
 *
 * A plain call starts an attempt and resolves with its signal, which the screen's cancel aborts —
 * the prompt it precedes ends with it, sheet and retries included. A sign-in that needs a second
 * prompt calls the gate again with that signal: every device holds for
 * one tap on a sheet that says why a second approval is needed — no probe, the first prompt just
 * proved the route — and a cancelled attempt is refused at once without touching a newer attempt's
 * waiter. Unmount and `dismiss` abort nothing: a sign-in past
 * its prompt finishes, and its keys reach the wallet the screen left for — but a gone screen holds
 * no second prompt, so asking it again is refused.
 */
export type GateState =
  | { kind: "idle" }
  | { kind: "probing" }
  /**
   * `reach` is what the browser said about reaching another device, so the steps can name one.
   * `proceed` takes the route the user picked where there was one to pick: a creation asks for a
   * cross-device authenticator, so naming the route opens the sheet on it. An assertion offers no
   * choice and passes none — the browser weighs a hint against what it can already reach — and the
   * gate is then only the moment before the sheet, which is worth having on its own. `prompt` is
   * what the screen renders: the phone steps before a first prompt, or the "approve again" tap
   * before a second.
   */
  | {
      kind: "awaiting-action"
      proceed: (hint?: PasskeyHint) => void
      reach: PhoneReach
      prompt: GatePrompt
    }

export type GatePrompt = "phone-steps" | "approve-again"

export type GateOptions = {
  /** The attempt whose second passkey prompt this gate precedes. */
  again?: AbortSignal
}

export type CeremonyGate = (options?: GateOptions) => Promise<AbortSignal | undefined>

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
  /** The user's cancel: the held sheet goes, and so does the attempt behind it. */
  cancel: () => void
  /** The sheet goes — the screen is moving on — but an attempt past its prompt runs on. */
  dismiss: () => void
} {
  const [state, setState] = useState<GateState>(IDLE)
  const pending = useRef<Attempt | undefined>(undefined)
  const attempt = useRef<AbortController | undefined>(undefined)
  const mounted = useRef(true)

  const dismiss = useCallback(() => {
    pending.current?.reject(new GateCancelledError())
    pending.current = undefined
    setState(IDLE)
  }, [])

  const cancel = useCallback(() => {
    dismiss()
    attempt.current?.abort()
  }, [dismiss])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      dismiss()
    }
  }, [dismiss])

  /** Hold in `awaiting-action` until the user proceeds; `probeFirst` asks the browser about a phone. */
  const hold = useCallback(async (prompt: GatePrompt, probeFirst: boolean) => {
    // The waiter is registered before the probe, so a cancel during a probe that never settles
    // still ends the call at once.
    const waiter: Attempt = { reject: () => {} }
    const cancelled = new Promise<never>((_, reject) => (waiter.reject = reject))
    pending.current = waiter
    let reach: PhoneReach = "unknown"
    if (probeFirst) {
      setState({ kind: "probing" })
      reach = await Promise.race([probe(), cancelled])
      if (pending.current !== waiter) throw new GateCancelledError()
      if (!mayStartLaptopCeremony(reach)) {
        pending.current = undefined
        setState(IDLE)
        throw new PhoneUnreachableError()
      }
    }
    await new Promise<void>((resolve, reject) => {
      waiter.reject = reject
      setState({
        kind: "awaiting-action",
        reach,
        prompt,
        proceed: (hint) => {
          // A button from an earlier render must not release a later call's waiter.
          if (pending.current !== waiter) return
          pending.current = undefined
          if (hint) getAuthService().useLaptopRoute([hint])
          setState(IDLE)
          resolve()
        },
      })
    })
    // The screen may have gone between the tap and this continuation; its prompt goes with it.
    if (!mounted.current) throw new GateCancelledError()
  }, [])

  const gate = useCallback<CeremonyGate>(
    async (options) => {
      if (options?.again) {
        const signal = options.again
        if (signal.aborted || !mounted.current) throw new GateCancelledError()
        await hold("approve-again", false)
        return signal
      }
      cancel()
      const controller = new AbortController()
      attempt.current = controller
      if (posture() === "laptop") await hold("phone-steps", true)
      return controller.signal
    },
    [cancel, hold, posture],
  )

  return { gate, state, cancel, dismiss }
}
