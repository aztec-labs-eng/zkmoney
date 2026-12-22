import { WalletError } from "@obsidion/core/errors"
import type { PasskeyTypes, SignInRoute } from "@obsidion/core/types"
import {
  memoryStore,
  type PasskeyPolicy,
  type ReadonlyStore,
  type RouteRefusal,
} from "@obsidion/front-core/headless"

export type CeremonyPurpose = "create" | "sign-in"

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
  | {
      kind: "awaiting-action"
      prompt: GatePrompt
      reach: P["reach"]
      creation: P["creation"]
      openOn?: P["choice"]
      reopened?: P["reopen"]
      proceed: (choice?: P["choice"]) => void
    }

export type UnheldPick<P extends PasskeyTypes = PasskeyTypes> = {
  choice: P["choice"]
  supported: readonly string[]
}

export type GateOptions<P extends PasskeyTypes = PasskeyTypes> = {
  purpose?: CeremonyPurpose
  again?: AbortSignal
  unheld?: UnheldPick<P>
  openOn?: P["choice"]
  reopened?: P["reopen"]
}

export const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i])

export type CeremonyGate<P extends PasskeyTypes = PasskeyTypes> = (
  options?: GateOptions<P>,
) => Promise<GateResult<P>>

export type AttemptGate = (options?: { again?: AbortSignal }) => Promise<{ signal: AbortSignal }>

export const gateCancelled = () =>
  new WalletError("passkey.gateCancelled", "The passkey step was cancelled before it started.")

export function isGateCancelled(err: unknown): boolean {
  return err instanceof WalletError && err.code === "passkey.gateCancelled"
}

const IDLE = { kind: "idle" } as const

type Probed<P extends PasskeyTypes> = { reach: P["reach"]; creation: P["creation"] }

export interface GateAuth<P extends PasskeyTypes = PasskeyTypes> {
  probePhoneReach(): Promise<P["reach"]>
  probeLaptopCreation(): Promise<P["creation"]>
}

export interface GateSession<P extends PasskeyTypes = PasskeyTypes> {
  auth: GateAuth<P>
  device: ReadonlyStore<{ localRefusals: number }>
  page: { platform: { passkey: PasskeyPolicy<P> } }
}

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

type GateScreen<P extends PasskeyTypes> = {
  passkey: PasskeyPolicy<P>
  auth: GateAuth<P>
  refusals(): number
}

export function openCeremonyGate<P extends PasskeyTypes>(
  session: () => GateSession<P>,
  { holdsSignIn = true }: { holdsSignIn?: boolean } = {},
) {
  const state = memoryStore<GateState<P>>(IDLE)
  let pending: Attempt | undefined
  let attempt: AbortController | undefined
  let mounted = true

  const dismiss = () => {
    pending?.reject(gateCancelled())
    pending = undefined
    state.set(IDLE)
  }

  const cancel = () => {
    dismiss()
    attempt?.abort()
  }

  const hold = async (
    screen: GateScreen<P>,
    params: {
      prompt: GatePrompt
      purpose: CeremonyPurpose
      probeFirst: boolean
      unheld?: UnheldPick<P>
      openOn?: P["choice"]
      reopened?: P["reopen"]
    },
  ): Promise<Probed<P> & { choice?: P["choice"] }> => {
    const { passkey } = screen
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
          if (pending !== waiter) return
          pending = undefined
          state.set(IDLE)
          resolve(choice)
        },
      })
    })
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

export const phoneInReach = (refusal: RouteRefusal): boolean =>
  refusal.route === "this-device" && refusal.reach !== "no-hybrid"
