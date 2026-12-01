import { WalletError } from "@obsidion/core/errors"
import type { PasskeyTypes, SignInRoute } from "@obsidion/core/types"
import {
  memoryStore,
  type PasskeyPolicy,
  type ReadonlyStore,
  type RouteRefusal,
} from "@obsidion/front-core/headless"

/**
 * The moment before a passkey ceremony. Every flow that can end in one awaits the gate its screen
 * owns. On a laptop the gate holds the screen in an "awaiting action" state and resolves once the
 * user taps Continue; a creation additionally checks the browser can reach a phone and whether
 * this laptop may create on its own password manager, and hands back the option the user picked
 * and the route it asks for. A sign-in picks no device — the browser's own account chooser
 * lists whatever holds the passkey — so it just shows a "Sign in" sheet and resolves with no
 * route. A phone resolves at once: its own passkey is the only route the policy accepts there.
 *
 * A sign-in that needs a second prompt calls the gate again with that signal: every device holds
 * for one tap on a sheet that says why a second approval is needed.
 *
 * Cancel and the screen's end reject with a cancel, never an error. `dismiss` drops the held sheet but lets
 * a ceremony past its prompt finish; `cancel` also aborts the attempt behind it.
 */
export type CeremonyPurpose = "create" | "sign-in"

/**
 * What the gate resolves with: the attempt signal, the option a creation picked and the route it
 * asks for, and what the probes said. Only a creation carries `creation`. `P` is the front's
 * passkey policy's terms, handed back as its policy named them.
 */
export type GateResult<P extends PasskeyTypes = PasskeyTypes> = {
  signal: AbortSignal
  choice?: P["choice"]
  route?: SignInRoute
  reach: P["reach"]
  creation?: P["creation"]
}

export type GatePrompt = "phone-steps" | "sign-in" | "approve-again"

export type GateState<P extends PasskeyTypes = PasskeyTypes> =
  | { kind: "idle" }
  | { kind: "probing" }
  /**
   * `prompt` is what the screen renders: the "Sign in" sheet, the creation steps, or the tap before
   * a second prompt. `reach` and `creation` are what the browser said, so the creation steps can
   * name a device and offer this computer. `openOn` is the option the sheet opens on when the
   * screen asks for one; `reopened` says why a sheet re-opened after a creation made nothing.
   * `proceed` takes the option a creation picked (a sign-in passes none).
   */
  | {
      kind: "awaiting-action"
      prompt: GatePrompt
      reach: P["reach"]
      creation: P["creation"]
      openOn?: P["choice"]
      reopened?: P["reopen"]
      proceed: (choice?: P["choice"]) => void
    }

/** A pick the screen's own sheet took, with the managers its Supported passkeys listed. */
export type UnheldPick<P extends PasskeyTypes = PasskeyTypes> = {
  choice: P["choice"]
  supported: readonly string[]
}

export type GateOptions<P extends PasskeyTypes = PasskeyTypes> = {
  /** What the ceremony is for; a sign-in shows the "Sign in" sheet, a creation the phone steps. Default sign-in. */
  purpose?: CeremonyPurpose
  /** The attempt whose second passkey prompt this gate precedes. */
  again?: AbortSignal
  /**
   * The option the screen's own creation sheet picked with its tap: the gate still probes (a
   * below-floor laptop is refused) and holds no sheet of its own while the fresh options still
   * offer that option with the same managers. Otherwise it holds the sheet on where the pick now
   * lands, so the user taps again.
   */
  unheld?: UnheldPick<P>
  /** Hold the creation sheet on this option: a refusal's way back, or a closed prompt's. */
  openOn?: P["choice"]
  /** Why the sheet re-opens after a creation made nothing. */
  reopened?: P["reopen"]
}

export const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

export type CeremonyGate<P extends PasskeyTypes = PasskeyTypes> = (
  options?: GateOptions<P>,
) => Promise<GateResult<P>>

/** What a ceremony asks of a gate: the attempt before its first prompt, and the tap before a second. */
export type AttemptGate = (options?: { again?: AbortSignal }) => Promise<{ signal: AbortSignal }>

/** The gate was cancelled before the passkey step started, so no prompt opened. */
export const gateCancelled = () =>
  new WalletError("passkey.gateCancelled", "The passkey step was cancelled before it started.")

export function isGateCancelled(err: unknown): boolean {
  return err instanceof WalletError && err.code === "passkey.gateCancelled"
}

const IDLE = { kind: "idle" } as const

/** What the browser said: whether it reaches a phone, and whether this computer may create. */
type Probed<P extends PasskeyTypes> = { reach: P["reach"]; creation: P["creation"] }

/** What the gate asks the auth service: the browser's two probes. */
export interface GateAuth<P extends PasskeyTypes = PasskeyTypes> {
  probePhoneReach(): Promise<P["reach"]>
  probeLaptopCreation(): Promise<P["creation"]>
}

/** What a gate reads of the session: its auth's probes, the device's refusals and the page's passkey policy. */
export interface GateSession<P extends PasskeyTypes = PasskeyTypes> {
  auth: GateAuth<P>
  device: ReadonlyStore<{ localRefusals: number }>
  page: { platform: { passkey: PasskeyPolicy<P> } }
}

/** One gate() call; `reject` points at whatever the call is currently waiting on. */
type Attempt = { reject: (err: Error) => void }

async function probeReach<P extends PasskeyTypes>(passkey: PasskeyPolicy<P>, auth: GateAuth<P>) {
  try {
    return await auth.probePhoneReach()
  } catch {
    return passkey.unprobed.reach
  }
}

async function probeCreation<P extends PasskeyTypes>(passkey: PasskeyPolicy<P>, auth: GateAuth<P>) {
  try {
    return await auth.probeLaptopCreation()
  } catch {
    return passkey.unprobed.creation
  }
}

/** Both probes for one attempt, so a creation sheet never opens on half an answer. */
async function probe<P extends PasskeyTypes>(
  passkey: PasskeyPolicy<P>,
  auth: GateAuth<P>,
): Promise<Probed<P>> {
  const [reach, creation] = await Promise.all([
    probeReach(passkey, auth),
    probeCreation(passkey, auth),
  ])
  return { reach, creation }
}

/**
 * A creation sheet's own probes, per showing (useScreenFlow), over the front's passkey policy:
 * `answers` is unset until both land.
 */
export function openCreationProbe<P extends PasskeyTypes>(
  passkey: PasskeyPolicy<P>,
  auth: GateAuth<P>,
) {
  const answers = memoryStore<Probed<P> | undefined>(undefined)
  return {
    answers: answers.readonly,
    start: (signal: AbortSignal) =>
      void probe(passkey, auth).then((probed) => signal.aborted || answers.set(probed)),
  }
}

/** What one gate call reads of its screen's session: the passkey policy, the probes and the refusals. */
type GateScreen<P extends PasskeyTypes> = {
  passkey: PasskeyPolicy<P>
  auth: GateAuth<P>
  /** The device's `localRefusals`. */
  refusals(): number
}

/**
 * The gate a screen owns, per showing (useScreenFlow), over the latest render's session. `state` is
 * what the screen renders. `holdsSignIn: false` is for a screen whose own buttons are the tap
 * before a sign-in's first prompt: the gate then hands out the attempt at once on every posture
 * instead of holding the "Sign in" sheet. The second-prompt hold and a creation's steps are
 * unaffected.
 */
export function openCeremonyGate<P extends PasskeyTypes>(
  session: () => GateSession<P>,
  { holdsSignIn = true }: { holdsSignIn?: boolean } = {},
) {
  const state = memoryStore<GateState<P>>(IDLE)
  let pending: Attempt | undefined
  let attempt: AbortController | undefined
  let mounted = true

  /** The sheet goes — the screen is moving on — but an attempt past its prompt runs on. */
  const dismiss = () => {
    pending?.reject(gateCancelled())
    pending = undefined
    state.set(IDLE)
  }

  /** The user's cancel: the held sheet goes, and so does the attempt behind it. */
  const cancel = () => {
    dismiss()
    attempt?.abort()
  }

  /**
   * Hold in `awaiting-action` until the user proceeds; `probeFirst` (a creation only) asks the
   * browser about a phone and this computer first, so the steps can name a device and a below-floor
   * laptop is refused.
   */
  const hold = async (
    screen: GateScreen<P>,
    params: {
      prompt: GatePrompt
      purpose: CeremonyPurpose
      probeFirst: boolean
      /** The screen's own sheet already took the tap: resolve straight after the probe, no sheet. */
      unheld?: UnheldPick<P>
      openOn?: P["choice"]
      reopened?: P["reopen"]
    },
  ): Promise<Probed<P> & { choice?: P["choice"] }> => {
    const { passkey } = screen
    // The waiter is registered before any async work, so a cancel during a probe that never settles
    // still ends the call at once.
    const waiter: Attempt = { reject: () => {} }
    const cancelled = new Promise<never>((_, reject) => (waiter.reject = reject))
    pending = waiter
    let probed: Probed<P> = passkey.unprobed
    let openOn = params.openOn
    if (params.probeFirst) {
      state.set({ kind: "probing" })
      probed = await Promise.race([probe(passkey, screen.auth), cancelled])
      if (pending !== waiter) throw gateCancelled()
      if (params.purpose === "create" && !passkey.mayStartLaptopCeremony(probed.reach)) {
        pending = undefined
        state.set(IDLE)
        throw passkey.phoneUnreachable()
      }
      if (params.unheld && !openOn) {
        const { choice, supported } = params.unheld
        const refusals = screen.refusals()
        const fresh = passkey.sheetOptions({ ...probed, preferred: choice, refusals })
        const now = fresh.options.find((o) => o.id === choice)
        if (now && sameList(now.supported, supported)) {
          pending = undefined
          state.set(IDLE)
          if (!mounted) throw gateCancelled()
          return { ...probed, choice }
        }
        // The pick no longer means what the user saw: the sheet again, never another device in
        // silence. The same option behind other managers is a new pick, so the sheet opens fresh.
        openOn = now ? passkey.sheetOptions({ ...probed, refusals }).selected : fresh.selected
      }
    }
    const choice = await new Promise<P["choice"] | undefined>((resolve, reject) => {
      waiter.reject = reject
      state.set({
        kind: "awaiting-action",
        prompt: params.prompt,
        ...probed,
        openOn,
        reopened: params.reopened,
        proceed: (choice) => {
          // A button from an earlier render must not release a later call's waiter.
          if (pending !== waiter) return
          pending = undefined
          state.set(IDLE)
          resolve(choice)
        },
      })
    })
    // The screen may have gone between the tap and this continuation; its prompt goes with it.
    if (!mounted) throw gateCancelled()
    return { ...probed, choice }
  }

  const gate: CeremonyGate<P> = async (options) => {
    const { auth, device, page } = session()
    const { passkey } = page.platform
    const screen: GateScreen<P> = { passkey, auth, refusals: () => device.get().localRefusals }
    const purpose = options?.purpose ?? "sign-in"
    if (options?.again) {
      const signal = options.again
      if (signal.aborted || !mounted) throw gateCancelled()
      await hold(screen, { prompt: "approve-again", purpose, probeFirst: false })
      return { signal, reach: passkey.unprobed.reach }
    }
    cancel()
    const controller = new AbortController()
    attempt = controller
    // A sign-in that owns its own screen's tap (EnterAppScreen, `holdsSignIn: false`) asks nothing
    // here; a phone otherwise resolves at once, its own passkey the only route the policy accepts.
    const signIn = purpose === "sign-in"
    if (signIn && !holdsSignIn) return { signal: controller.signal, reach: passkey.unprobed.reach }
    if (!passkey.onLaptop()) return { signal: controller.signal, reach: passkey.unprobed.reach }
    const { choice, reach, creation } = await hold(screen, {
      prompt: signIn ? "sign-in" : "phone-steps",
      purpose,
      probeFirst: !signIn,
      ...(signIn
        ? {}
        : {
            unheld: options?.unheld,
            openOn: options?.openOn,
            reopened: options?.reopened,
          }),
    })
    return {
      signal: controller.signal,
      ...(choice ? { choice, route: passkey.routeForChoice(choice) } : {}),
      reach,
      ...(signIn ? {} : { creation }),
    }
  }

  return {
    state: state.readonly,
    gate,
    cancel,
    dismiss,
    /**
     * The screen showed: a held tap resolves into it. Its end drops the sheet, and a tap it held
     * resolves into nothing.
     */
    start(signal: AbortSignal) {
      mounted = true
      signal.addEventListener(
        "abort",
        () => {
          mounted = false
          dismiss()
        },
        { once: true },
      )
    },
  }
}

/** A phone can take over a creation that this computer's route refused. */
export const phoneInReach = (refusal: RouteRefusal): boolean =>
  refusal.route === "this-device" && refusal.reach !== "no-hybrid"
