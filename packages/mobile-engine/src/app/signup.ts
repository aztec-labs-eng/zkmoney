// The sign-up: the tag the claim server draws, or the own tag the person checks, over front-core's
// signup stash, draw and tag check, then the account of the passkey made for it, which claims it.
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationKind } from "@obsidion/core/types"
import {
  batch,
  createSignupStash,
  derived,
  drawTag,
  memoryStore,
  NameTakenError,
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
  type SignupStage as ClaimStage,
  type TabStash,
} from "@obsidion/front-core"
import type {
  EngineFailure,
  EngineSignup,
  SignupAction,
  SignupRefusal,
  SignupStage,
  SignupStep,
} from "../protocol"
import type { ClaimTag } from "./claim"

/** What a registration of each kind is asked to deposit, in 18-dp base units. */
export type RegistrationAsks = Readonly<Record<RegistrationKind, bigint>>

export const ASK_DECIMALS = 18

/** The page keeps the sign-up in memory alone: a reload starts it over. */
const NO_STASH: TabStash = { get: () => null, set: () => undefined, remove: () => undefined }

/** The claim server reserves the tag, then the page derives the address the deposit goes to. */
const claimStage = (stage: ClaimStage): SignupStage =>
  stage === "derive" || stage === "broadcast" ? "settingUp" : "reserving"

/** What a failure to open the account or claim the tag leaves the person to do. */
const refusalOf = (e: unknown): SignupRefusal => {
  if (e instanceof NameTakenError) return "tagTaken"
  if (!(e instanceof WalletError)) return "claimFailed"
  if (e.code === "onboarding.alreadyClaimed" || e.code === "onboarding.alreadyClaimedOther")
    return "alreadyClaimed"
  return e.code === "onboarding.tagMismatch" ? "passkeyMismatch" : "claimFailed"
}

export interface SignupDeps {
  /** The booted wallet, whose claim server and bridge every draw and tag check reads. */
  wallet: Service<{ names: NamePage }>
  query: QueryFactory
  asks: RegistrationAsks
  /** How the page words a failure on the bridge. */
  failureOf(e: unknown): EngineFailure
  /** Opens the account of the passkey made for `tag`, the chosen tag. */
  open(tag: string): Promise<void>
  /** Claims a tag for the account `open` opened. */
  claim: ClaimTag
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

export function openSignup({ wallet, query, asks, failureOf, open, claim }: SignupDeps): Signup {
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
  const refusal = memoryStore<SignupRefusal | undefined>(undefined)
  const stage = memoryStore<SignupStage | undefined>(undefined)
  /** How far the sign-up's account has come, once it opened. */
  const reached = memoryStore<
    Extract<SignupStep, "created" | "claimed" | "registered"> | undefined
  >(undefined)
  /** iOS is making a passkey, which an account must not open beside. */
  let making = false
  let claiming = false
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
  const chosenTag = () => {
    const chosen = signup.state.get().chosenTag
    if (!chosen) throw new WalletError("invariant", "no tag is chosen")
    return chosen
  }
  /** Publishes why the account or its claim failed, and what that leaves the person to do. */
  const refused = (e: unknown) =>
    batch(() => {
      failure.set(e)
      refusal.set(refusalOf(e))
    })
  /** Claims the chosen tag for the sign-up's account, with each stage on the state. */
  const claimChosen = async () => {
    if (claiming) throw new WalletError("operation.running", "the tag is being claimed")
    const { tag, route } = chosenTag()
    const grantToken = signup.grantToken(tag)
    claiming = true
    stage.set("reserving")
    try {
      const outcome = await claim({ tag, route, ...(grantToken && { grantToken }), asks }, (now) =>
        stage.set(claimStage(now)),
      )
      batch(() => {
        reached.set(outcome.kind === "custody" ? "registered" : "claimed")
        // A registered tag has spent its grant.
        if (outcome.kind === "custody") signup.clearGrant(tag)
      })
      return null
    } catch (e) {
      refused(e)
      throw e
    } finally {
      claiming = false
      stage.set(undefined)
    }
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
    [signup.state, drawing, failure, refusal, tags.view, stage, reached],
    (stash, busy, failed, refusing, field, now, opened): EngineSignup => ({
      step: opened ?? (stash.drawnOffer ? "drawn" : "landing"),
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
      ...(refusing && { refusal: refusing }),
    }),
  )

  return {
    state,
    async act(action) {
      batch(() => {
        failure.set(undefined)
        refusal.set(undefined)
      })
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
          const chosen = chosenTag()
          stopDraw()
          stage.set("account")
          try {
            await open(chosen.tag)
          } catch (e) {
            batch(() => {
              stage.set(undefined)
              if (e instanceof WalletError && e.code === "onboarding.tagMismatch") refused(e)
            })
            throw e
          }
          batch(() => {
            stage.set(undefined)
            reached.set("created")
          })
          return claimChosen()
        }
        case "claim":
          if (reached.get() !== "created")
            throw new WalletError("invariant", "no account of the sign-up waits for its claim")
          return claimChosen()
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
