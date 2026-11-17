// The sign-up: the tag the claim server draws, or the own tag the person checks, over front-core's
// signup stash, draw and tag check, then the account of the passkey made for it, which claims it.
import { bestEffort, WalletError } from "@obsidion/core/errors"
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
  type Database,
  type NamePage,
  type ProbePage,
  type QueryFactory,
  type ReadonlyStore,
  type Service,
  type SignupStage as ClaimStage,
  type TabStash,
} from "@obsidion/front-core"
import { passkeyWritten } from "@obsidion/passkey-web"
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

/** The key the wallet's store keeps the sign-up under. */
const KEPT = "stash"
/** The mark that a passkey may have been made for the kept sign-up, and no claim filed. */
const PASSKEY_MADE = "passkeyMade"

/** The values the wallet's store kept, or none when it holds none it can read. */
function keptBy(raw: string | undefined): ReadonlyMap<string, string> {
  if (!raw) return new Map()
  try {
    const values: unknown = JSON.parse(raw)
    if (typeof values !== "object" || values === null) return new Map()
    return new Map(
      Object.entries(values).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    )
  } catch {
    return new Map()
  }
}

/** What an earlier launch kept, read through front-core's stash, which writes nothing back. */
const leftBy = (left: ReadonlyMap<string, string>): TabStash => ({
  get: (key) => left.get(key) ?? null,
  set: () => undefined,
  remove: () => undefined,
})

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
  /**
   * The booted wallet, whose claim server and bridge every draw and tag check reads, and whose
   * store keeps the sign-up across the app's close.
   */
  wallet: Service<{ names: NamePage; signupStore: Database }>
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
  /** Ends the sign-up, which a sign-in does: stops its draw, and drops what the wallet's store keeps. */
  end(): void
  close(): void
}

export function openSignup({ wallet, query, asks, failureOf, open, claim }: SignupDeps): Signup {
  /** The stash's values and the passkey's mark, which the wallet's store keeps as one. */
  const kept = new Map<string, string>()
  /** The store the last write went to, which a wipe of the page's data replaces. */
  let wroteTo: Database | undefined
  let flushing = false
  /**
   * Writes every value in one transaction, once the change that called it has made all of its own:
   * a close between two writes never leaves one tag with another's grant.
   */
  const flush = () => {
    if (flushing) return
    flushing = true
    queueMicrotask(() => {
      flushing = false
      const store = valueOf(wallet)?.signupStore
      if (!store) return
      wroteTo = store
      const value = kept.size > 0 ? JSON.stringify(Object.fromEntries(kept)) : undefined
      void bestEffort(
        "unknown",
        store.write(async (w) => (value === undefined ? w.remove(KEPT) : w.put(KEPT, value))),
      )
    })
  }
  const keep = (key: string, value?: string) => {
    if (value === undefined) kept.delete(key)
    else kept.set(key, value)
    flush()
  }
  /** Drops what the wallet's store keeps of the sign-up. */
  const drop = () => {
    kept.clear()
    flush()
  }
  // A wipe of the page's data boots the wallet again over an empty store, where the sign-up goes on.
  const offWallet = wallet.subscribe(() => {
    const store = valueOf(wallet)?.signupStore
    if (store && wroteTo && store !== wroteTo) flush()
  })
  const signup = createSignupStash({ get: () => null, set: keep, remove: (key) => keep(key) })
  /** A passkey may have been made for the sign-up an earlier launch kept, and no claim filed. */
  const unsaved = memoryStore(false)
  let restoring: Promise<void> | undefined
  /**
   * Puts back the sign-up an earlier launch kept, once the wallet boots: the drawn tag, the chosen
   * one and the grant its claim spends. The typed tag starts over. Every value comes from a booted
   * wallet, so nothing restored replaces one of this launch's.
   */
  const restore = () =>
    (restoring ??= wallet.ready().then(
      async ({ signupStore }) => {
        const left = keptBy(await bestEffort("unknown", signupStore.get(KEPT)))
        const earlier = createSignupStash(leftBy(left)).state.get()
        batch(() => {
          if (earlier.grant?.handle)
            signup.stashDrawnGrant(earlier.grant.handle, earlier.grant.token)
          if (earlier.drawnOffer) signup.setDrawnOffer(earlier.drawnOffer)
          if (earlier.chosenTag) signup.setChosenTag(earlier.chosenTag)
          if (left.has(PASSKEY_MADE)) keep(PASSKEY_MADE, "true")
          unsaved.set(left.has(PASSKEY_MADE))
        })
      },
      (e: unknown) => {
        // The next action tries again, once the wallet boots.
        restoring = undefined
        throw e
      },
    ))
  void bestEffort("unknown", restore())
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
  const end = () => {
    stopDraw()
    drop()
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
        unsaved.set(false)
      })
      // The account's records hold the claim now, and a sign-in with its passkey finds it.
      end()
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
    [signup.state, drawing, failure, refusal, tags.view, stage, reached, unsaved],
    (stash, busy, failed, refusing, field, now, opened, left): EngineSignup => ({
      step: opened ?? (stash.drawnOffer ? "drawn" : "landing"),
      ...(left && !opened && { unsaved: true }),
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
      // An action waits for the sign-up an earlier launch kept, which the boot restores. Create
      // Account shows its spinner meanwhile, as it does while the boot runs.
      const starting = action.action === "start" && !draw && !signup.state.get().drawnOffer
      if (starting) drawing.set(true)
      await bestEffort("unknown", restore())
      switch (action.action) {
        case "start":
          if (!draw && !signup.state.get().drawnOffer) await drawn(signup.setDrawnOffer)
          else if (starting && !draw) drawing.set(false)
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
            unsaved.set(false)
            drop()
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
      // iOS may finish the passkey after the page closes, which the next launch must say.
      const marked = kept.has(PASSKEY_MADE)
      keep(PASSKEY_MADE, "true")
      try {
        return await make((now) => stage.set(now))
      } catch (e) {
        if (!marked && !passkeyWritten(e)) keep(PASSKEY_MADE)
        throw e
      } finally {
        making = false
        stage.set(undefined)
      }
    },
    end,
    close() {
      stopDraw()
      checks.abort()
      offWallet()
    },
  }
}
