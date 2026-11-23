import type { SignInRoute } from "@obsidion/core/types"
import type { memoryStore } from "@obsidion/front-core/headless"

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
 * Cancel and unmount reject with a cancel, never an error. `dismiss` drops the held sheet but lets
 * a ceremony past its prompt finish; `cancel` also aborts the attempt behind it.
 */
export type CeremonyPurpose = "create" | "sign-in"

/**
 * The passkey policy's and the passkey service's types, which this domain passes through without
 * reading them: what a probe says, the creation sheet's options, a recovery's result, a tag's
 * account and its keys, and the scope a request is reported under. A front names its own by
 * declaration merging; one it leaves unnamed falls back to what this domain reads of it.
 */
export interface PasskeyTerms {}

type Reach = PasskeyTerms extends { reach: infer T } ? T : string
type Creation = PasskeyTerms extends { creation: infer T } ? T : unknown
type Choice = PasskeyTerms extends { choice: infer T extends string } ? T : string
type Reopen = PasskeyTerms extends { reopen: infer T } ? T : string

/**
 * What the gate resolves with: the attempt signal, the option a creation picked and the route it
 * asks for, and what the probes said. Only a creation carries `creation`.
 */
export type GateResult = {
  signal: AbortSignal
  choice?: Choice
  route?: SignInRoute
  reach: Reach
  creation?: Creation
}

export type GatePrompt = "phone-steps" | "sign-in" | "approve-again"

export type GateState =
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
      reach: Reach
      creation: Creation
      openOn?: Choice
      reopened?: Reopen
      proceed: (choice?: Choice) => void
    }

/** A pick the screen's own sheet took, with the managers its Supported passkeys listed. */
export type UnheldPick = { choice: Choice; supported: readonly string[] }

export type GateOptions = {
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
  unheld?: UnheldPick
  /** Hold the creation sheet on this option: a refusal's way back, or a closed prompt's. */
  openOn?: Choice
  /** Why the sheet re-opens after a creation made nothing. */
  reopened?: Reopen
}

export const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

export type CeremonyGate = (options?: GateOptions) => Promise<GateResult>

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

/** What the browser said: whether it reaches a phone, and whether this computer may create. */
type Probed = { reach: Reach; creation: Creation }

/** What the gate runs of front-core, and the passkey policy it asks: each front's own. */
export interface CeremonyGateDeps {
  memoryStore: typeof memoryStore
  /** What a sign-in, a phone, or a failed probe says: no phone reach known, and no laptop creation. */
  unprobed: Probed
  /** Whether a laptop may start a creation, with what the browser said about reaching a phone. */
  mayStartLaptopCeremony(reach: Reach): boolean
  /** The refusal of a creation on a laptop that cannot reach a phone. */
  phoneUnreachable(): Error
  /** The route a creation's pick asks for. */
  routeForChoice(choice: Choice): SignInRoute
  /** The creation sheet's options for what the probes said, with the page's own reads taken now. */
  sheetOptions(input: Probed & { preferred?: Choice; refusals: number }): {
    options: readonly { id: Choice; supported: readonly string[] }[]
    selected: Choice
  }
}

/** What the gate asks the auth service: the browser's two probes. */
export interface GateAuth {
  probePhoneReach(): Promise<Reach>
  probeLaptopCreation(): Promise<Creation>
}

/** One gate() call; `reject` points at whatever the call is currently waiting on. */
type Attempt = { reject: (err: Error) => void }

async function probeReach(deps: Pick<CeremonyGateDeps, "unprobed">, auth: GateAuth) {
  try {
    return await auth.probePhoneReach()
  } catch {
    return deps.unprobed.reach
  }
}

async function probeCreation(deps: Pick<CeremonyGateDeps, "unprobed">, auth: GateAuth) {
  try {
    return await auth.probeLaptopCreation()
  } catch {
    return deps.unprobed.creation
  }
}

/** Both probes for one attempt, so a creation sheet never opens on half an answer. */
async function probe(deps: Pick<CeremonyGateDeps, "unprobed">, auth: GateAuth): Promise<Probed> {
  const [reach, creation] = await Promise.all([probeReach(deps, auth), probeCreation(deps, auth)])
  return { reach, creation }
}

/** A creation sheet's own probes, per showing (useScreenFlow): `answers` is unset until both land. */
export function openCreationProbe(
  deps: Pick<CeremonyGateDeps, "memoryStore" | "unprobed">,
  auth: GateAuth,
) {
  const answers = deps.memoryStore<Probed | undefined>(undefined)
  return {
    answers: answers.readonly,
    start: (signal: AbortSignal) =>
      void probe(deps, auth).then((probed) => signal.aborted || answers.set(probed)),
  }
}

/**
 * What the gate reads of the screen that owns it, as of the call: its session's auth, the device's
 * refusals and posture, and whether the screen's own buttons are the tap before a sign-in.
 */
export interface GateScreen {
  auth: GateAuth
  /** The device's `localRefusals`. */
  refusals(): number
  onLaptop(): boolean
  /**
   * `false` is for a screen whose own buttons are the tap before a sign-in's first prompt: the gate
   * then hands out the attempt at once on every posture instead of holding the "Sign in" sheet. The
   * second-prompt hold and a creation's steps are unaffected.
   */
  holdsSignIn: boolean
}

/**
 * The gate a screen owns, from its mount to its unmount. `state` is what the screen renders;
 * `gate` takes the screen as of each call.
 */
export function openCeremonyGate(deps: CeremonyGateDeps) {
  const state = deps.memoryStore<GateState>(IDLE)
  let pending: Attempt | undefined
  let attempt: AbortController | undefined
  let mounted = true

  /** The sheet goes — the screen is moving on — but an attempt past its prompt runs on. */
  const dismiss = () => {
    pending?.reject(new GateCancelledError())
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
    screen: GateScreen,
    params: {
      prompt: GatePrompt
      purpose: CeremonyPurpose
      probeFirst: boolean
      /** The screen's own sheet already took the tap: resolve straight after the probe, no sheet. */
      unheld?: UnheldPick
      openOn?: Choice
      reopened?: Reopen
    },
  ): Promise<Probed & { choice?: Choice }> => {
    // The waiter is registered before any async work, so a cancel during a probe that never settles
    // still ends the call at once.
    const waiter: Attempt = { reject: () => {} }
    const cancelled = new Promise<never>((_, reject) => (waiter.reject = reject))
    pending = waiter
    let probed: Probed = deps.unprobed
    let openOn = params.openOn
    if (params.probeFirst) {
      state.set({ kind: "probing" })
      probed = await Promise.race([probe(deps, screen.auth), cancelled])
      if (pending !== waiter) throw new GateCancelledError()
      if (params.purpose === "create" && !deps.mayStartLaptopCeremony(probed.reach)) {
        pending = undefined
        state.set(IDLE)
        throw deps.phoneUnreachable()
      }
      if (params.unheld && !openOn) {
        const { choice, supported } = params.unheld
        const refusals = screen.refusals()
        const fresh = deps.sheetOptions({ ...probed, preferred: choice, refusals })
        const now = fresh.options.find((o) => o.id === choice)
        if (now && sameList(now.supported, supported)) {
          pending = undefined
          state.set(IDLE)
          if (!mounted) throw new GateCancelledError()
          return { ...probed, choice }
        }
        // The pick no longer means what the user saw: the sheet again, never another device in
        // silence. The same option behind other managers is a new pick, so the sheet opens fresh.
        openOn = now ? deps.sheetOptions({ ...probed, refusals }).selected : fresh.selected
      }
    }
    const choice = await new Promise<Choice | undefined>((resolve, reject) => {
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
    if (!mounted) throw new GateCancelledError()
    return { ...probed, choice }
  }

  const gate = async (
    options: GateOptions | undefined,
    screen: GateScreen,
  ): Promise<GateResult> => {
    const purpose = options?.purpose ?? "sign-in"
    if (options?.again) {
      const signal = options.again
      if (signal.aborted || !mounted) throw new GateCancelledError()
      await hold(screen, { prompt: "approve-again", purpose, probeFirst: false })
      return { signal, reach: deps.unprobed.reach }
    }
    cancel()
    const controller = new AbortController()
    attempt = controller
    // A sign-in that owns its own screen's tap (EnterAppScreen, `holdsSignIn: false`) asks nothing
    // here; a phone otherwise resolves at once, its own passkey the only route the policy accepts.
    const signIn = purpose === "sign-in"
    if (signIn && !screen.holdsSignIn)
      return { signal: controller.signal, reach: deps.unprobed.reach }
    if (!screen.onLaptop()) return { signal: controller.signal, reach: deps.unprobed.reach }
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
      ...(choice ? { choice, route: deps.routeForChoice(choice) } : {}),
      reach,
      ...(signIn ? {} : { creation }),
    }
  }

  return {
    state: state.readonly,
    gate,
    cancel,
    dismiss,
    /** The screen mounted: a held sheet resolves into it again. */
    mount() {
      mounted = true
    },
    /** The screen went: its sheet goes with it, and a tap it held resolves into nothing. */
    unmount() {
      mounted = false
      dismiss()
    },
  }
}
