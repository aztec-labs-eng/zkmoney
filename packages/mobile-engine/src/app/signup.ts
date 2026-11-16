// The sign-up: the tag the claim server draws, or the own tag the person checks, over front-core's
// signup stash, draw and tag check, and then the account of the passkey made for it.
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationKind } from "@obsidion/core/types"
import {
  batch,
  createSignupStash,
  derived,
  drawTag,
  memoryStore,
  normalizeTag,
  openTagPickFlow,
  tagRefusal,
  valueOf,
  within,
  type NamePage,
  type ProbePage,
  type QueryFactory,
  type ReadonlyStore,
  type Service,
  type TabStash,
} from "@obsidion/front-core"
import type { EngineFailure, EngineSignup, SignupAction, SignupStage } from "../protocol"

/** What a registration of each kind is asked to deposit, in 18-dp base units. */
export type RegistrationAsks = Readonly<Record<RegistrationKind, bigint>>

const ASK_DECIMALS = 18

/** The page keeps the sign-up in memory alone: a reload starts it over. */
const NO_STASH: TabStash = { get: () => null, set: () => undefined, remove: () => undefined }

export interface SignupDeps {
  /** The booted wallet, whose claim server and bridge every draw and tag check reads. */
  wallet: Service<{ names: NamePage }>
  query: QueryFactory
  asks: RegistrationAsks
  /** How the page words a failure on the bridge. */
  failureOf(e: unknown): EngineFailure
  /** Opens the account of the passkey made for `tag`, the chosen tag. */
  open(tag: string): Promise<void>
}

export interface Signup {
  state: ReadonlyStore<EngineSignup>
  act(action: SignupAction): Promise<null>
  /**
   * Runs `make`, which creates the sign-up's passkey, with the stage it reports on the state. It
   * refuses while another passkey is made.
   */
  creatingPasskey<T>(
    make: (stage: (now: Extract<SignupStage, "passkey" | "confirming">) => void) => Promise<T>,
  ): Promise<T>
  close(): void
}

export function openSignup({ wallet, query, asks, failureOf, open }: SignupDeps): Signup {
  const signup = createSignupStash(NO_STASH)
  const names = () => {
    const booted = valueOf(wallet)
    if (!booted) throw new WalletError("wallet.notReady")
    return booted.names
  }
  // A probe reads the wallet booted when it runs: `checkTag` types only once it has.
  const page: ProbePage = {
    query,
    get config() {
      return names().config
    },
    get chain() {
      return names().chain
    },
  }
  // The page sends no analytics.
  const tags = openTagPickFlow({ page, screen: "activation", signup, fire: () => undefined })
  const checks = new AbortController()
  tags.start(checks.signal)

  const drawing = memoryStore(false)
  const failure = memoryStore<unknown>(undefined)
  const stage = memoryStore<SignupStage | undefined>(undefined)
  const created = memoryStore(false)
  /** iOS is making a passkey, which an account must not open beside. */
  let making = false
  let draw: AbortController | undefined
  /** Drops the draw in flight: its action ends, and what the claim server returns changes nothing. */
  const stopDraw = () => {
    draw?.abort()
    draw = undefined
    drawing.set(false)
  }
  /** Draws a tag once the wallet has booted, and `adopt`s it with the grant its claim spends. */
  const drawn = async (adopt: (tag: string) => void) => {
    stopDraw()
    const run = (draw = new AbortController())
    drawing.set(true)
    try {
      const { names: booted } = await wallet.ready(run.signal)
      const { tag, grantToken } = await within(drawTag(booted), "draw", { signal: run.signal })
      if (run.signal.aborted) return
      batch(() => {
        signup.stashDrawnGrant(tag, grantToken)
        adopt(tag)
        stopDraw()
      })
    } catch (e) {
      if (run.signal.aborted) return
      batch(() => {
        failure.set(e)
        stopDraw()
      })
    }
  }
  const drawnTag = () => {
    const { drawnOffer } = signup.state.get()
    if (!drawnOffer) throw new WalletError("invariant", "no tag is drawn")
    return drawnOffer
  }
  const typedTag = (action: { tag: unknown }) => {
    if (typeof action.tag !== "string")
      throw new WalletError("invariant", "the action names no tag")
    return action.tag
  }

  const price = {
    drawn: { atomic: asks.earned_tag.toString(), decimals: ASK_DECIMALS },
    own: { atomic: asks.standard.toString(), decimals: ASK_DECIMALS },
  }
  const state = derived(
    [signup.state, drawing, failure, tags.view, stage, created],
    (stash, busy, failed, field, now, opened): EngineSignup => ({
      step: opened ? "created" : stash.drawnOffer ? "drawn" : "landing",
      ...(now && { stage: now }),
      drawing: busy,
      ...(stash.drawnOffer && { drawnTag: stash.drawnOffer }),
      ...(stash.chosenTag && {
        chosenTag: { tag: stash.chosenTag.tag, paid: stash.chosenTag.route === "paid" },
      }),
      tagCheck: {
        typed: field.typed,
        ...(field.name === null ? { breaks: tagRefusal(field.typed) } : { tag: field.name }),
        availability: field.status,
        checking: field.checking,
      },
      price,
      ...(failed !== undefined && { failure: failureOf(failed) }),
    }),
  )

  return {
    state,
    async act(action) {
      failure.set(undefined)
      switch (action.action) {
        case "start":
          if (!draw && !signup.state.get().drawnOffer) await drawn(signup.setDrawnOffer)
          return null
        case "shuffle":
          drawnTag()
          await drawn((tag) => {
            signup.setDrawnOffer(tag)
            signup.setChosenTag(undefined)
          })
          return null
        case "keep": {
          const tag = drawnTag()
          batch(() => {
            stopDraw()
            signup.setChosenTag({ tag, route: "random" })
          })
          return null
        }
        case "startOver":
          batch(() => {
            stopDraw()
            signup.setChosenTag(undefined)
            signup.setDrawnOffer(undefined)
            signup.clearGrant()
          })
          return null
        case "checkTag": {
          const tag = typedTag(action)
          await wallet.ready()
          tags.type(tag)
          return null
        }
        case "chooseTag": {
          const { name, available } = tags.view.get()
          if (!available || name === null || name !== normalizeTag(typedTag(action)))
            throw new WalletError("invariant", "the tag was not checked available")
          batch(() => {
            stopDraw()
            signup.setChosenTag({ tag: name, route: "paid" })
          })
          return null
        }
        case "create": {
          if (making) throw new WalletError("operation.running", "a passkey is being made")
          const chosen = signup.state.get().chosenTag
          if (!chosen) throw new WalletError("invariant", "no tag is chosen")
          stopDraw()
          stage.set("account")
          try {
            await open(chosen.tag)
          } catch (e) {
            stage.set(undefined)
            throw e
          }
          batch(() => {
            stage.set(undefined)
            created.set(true)
          })
          return null
        }
        default:
          throw new WalletError(
            "invariant",
            `no sign-up action named ${String((action as { action: unknown }).action)}`,
          )
      }
    },
    async creatingPasskey(make) {
      if (making) throw new WalletError("operation.running", "a passkey is being made")
      making = true
      try {
        return await make((now) => stage.set(now))
      } finally {
        making = false
        stage.set(undefined)
      }
    },
    close() {
      stopDraw()
      checks.abort()
    },
  }
}
