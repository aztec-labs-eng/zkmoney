import { useEffect, useRef, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import type { Hex } from "viem"
import {
  normalizeTag,
  useAccountContext,
  useAztecContext,
  useContractServiceContext,
  type PasskeyCredentialCandidate,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { failureCode, fireEvent } from "../../lib/analytics"
import {
  NoWalletForPasskeyError,
  currentDevicePosture,
  isPasskeyCancelled,
  isPasskeyPolicyError,
} from "@obsidion/passkey-web"
import { peekAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { checkAdmission, type AdmissionCheck } from "../identity/admission"
import { isGateCancelled, useCeremonyGate } from "../identity/ceremonyGate"
import { IosFloorNotice } from "../identity/IosFloorNotice"
import {
  ADMISSION_UNAVAILABLE,
  GRANTED_REGISTRATION,
  NO_PASSKEY_RECORDED,
  PASSKEY_KEY_MISMATCH,
  PASSKEY_NOT_OFFERED,
  PASSKEY_NOT_ON_DEVICE,
  PasskeyRefusal,
  QUEUED_REGISTRATION,
  REGISTRY_UNANCHORED,
  promptCauses,
  type RefusalState,
} from "../identity/PasskeyRefusal"
import { GateStep } from "../identity/PhoneSteps"
import { saveWalletIdentity } from "../identity/walletIdentity"
import { peekClaimStash } from "../paylink/claimStash"
import {
  BY_TAG_FAILURE_CODES,
  diagnoseUnknown,
  lookupPasskeyByTag,
  type UnknownDiagnosis,
} from "./findPasskeyByTag"
import {
  PasskeyMismatchError,
  confirmTag,
  enterWithPasskey,
  reservedTagMatch,
  type EnteredClaim,
  type EnterResult,
} from "./oxideOnboarding"
import { reservedNameHashes } from "./recoveryProbes"
import { InvitationChrome } from "./InvitationChrome"
import { OnboardingSpinnerBody } from "./OnboardingCard"
import { ConfirmTagModal } from "./steps/ConfirmTagModal"
import { FindPasskeyByTagStep, type ByTagNotice } from "./steps/FindPasskeyByTagStep"
import { InvitationStep } from "./steps/InvitationStep"

/** The tag's passkey as L1 records it, held from the read until the "Sign in" tap pins it. */
type Found = { tag: string; candidate: PasskeyCredentialCandidate; l2Address: string }

type Unclaimed = Extract<EnterResult, { reason: "unclaimed" }>

/** Which sign-in a result came from, and the tag it selected, for the branches shared by both. */
type Entry = {
  op: AbortController
  tag: string
  action: "enter" | "enter:by-tag"
  /** The tag's account, on the pinned path only. */
  l2Address?: string
}

/** The campaign's answer for a nameless account, once the caller's operation is still running. */
type CampaignAnswer = Exclude<AdmissionCheck, { status: "cancelled" }>

/** What the refusal card's retry re-runs: whichever action ran last. */
type LastAction =
  | { kind: "enter" }
  | { kind: "lookup"; tag: string }
  | ({ kind: "pinned" } & Found)
  | { kind: "nameless"; result: Unclaimed; entry: Omit<Entry, "op">; check: CampaignAnswer }

/**
 * `byTag` marks a refusal raised on the by-tag path, whose card offers "Try a different tag";
 * `committed`, one raised after an account was committed, whose only ways on are its retry and the
 * signup it continues.
 */
type Refusal = RefusalState & { byTag?: boolean; committed?: boolean }

/** A nameless account's claims as account-service holds them, and the tag the attempt carried. */
type Reserved = { nameHashes: Hex[]; ensDomain: string; tag: string }

/** The refusal row (by error name) each reading of a pinned `unknown` shows. */
const DIAGNOSIS_ROWS: Record<UnknownDiagnosis, string> = {
  REGISTRY_UNANCHORED,
  PASSKEY_KEY_MISMATCH,
}

const NETWORK_MESSAGE = "Couldn't check this passkey against the network. Try again."

/**
 * `raw` as a path inside this wallet, or undefined: parsed the way the browser will, so `//host`,
 * `/\host` and control characters the parser strips cannot name another origin.
 */
function walletPath(raw: string | undefined): string | undefined {
  if (!raw?.startsWith("/")) return undefined
  try {
    const url = new URL(raw, location.origin)
    // A normalised path can still start `//` (via `..` or `%2e`), which a later navigation would
    // read as protocol-relative.
    if (url.origin !== location.origin || url.pathname.startsWith("//")) return undefined
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return undefined
  }
}

/** The browser closed the prompt: a cancel, a "no passkeys" sheet, or a slot eviction. */
const closedPrompt = isPasskeyCancelled

/**
 * Returning user (/enter): as soon as the wallet is ready a phone opens the native passkey prompt
 * and a laptop holds at the phone steps until Continue — no page of its own. The assertion
 * re-derives the account and the claim is found on the L1 Registry; when no claim link supplied
 * the tag, the invitation page asks for the handle again, only to NAME the claim (the chain
 * stores its hash). A refusal from the passkey policy (wrong device, device-bound key, no wallet
 * found for the key) stays here with the reason and a retry, and so does any other failure (an
 * anchor that could not answer, a record mismatch): none of those is a reason to create an
 * account.
 *
 * A prompt that closed without a passkey, or a passkey no anchor names, offers "Find my passkey
 * by tag": the tag's credential id is read from its account on L1 and the browser is asked for
 * that exact passkey. The pinned prompt opens on a tap, never on the tail of the read, and the
 * anchors decide as for any sign-in. Every action runs under its own AbortController; the user's
 * cancel aborts it, and a result arriving after that is dropped — unless the account was already
 * committed, which is the point of no return: an entry completes, and a moved session reloads.
 */
export function EnterAppScreen() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const { setObsidionAccount } = useAccountContext()
  // Router state normally, and the URL when this screen replaced its own document. Only a path
  // inside the wallet counts: as a URL the destination is anyone's to write.
  const next = walletPath(useNextRoute() ?? params.get("next") ?? undefined)
  const handle = normalizeTag(params.get("handle") ?? "") ?? ""
  // `strict=1`: a by-tag entry reloaded after switching accounts; only the URL's tag names the claim.
  const strict = params.get("strict") === "1"
  // Dev-only `/enter?mock=confirm`: opens the confirm-tag modal with no passkey prompt.
  const mock = import.meta.env.DEV && params.get("mock") === "confirm"
  const [confirming, setConfirming] = useState(mock)
  // A stashed paylink is why most visitors reach this screen. Say so, so the passkey prompt reads
  // as the step between them and the money rather than an unexplained interruption.
  const [claimPending] = useState(() => !!peekClaimStash())
  const [error, setError] = useState<string>()
  // `name` is the error's stable name (`"error"` for anything the policy did not raise).
  const [refusal, setRefusal] = useState<Refusal>()
  // The tag naming the claim: the URL's until the by-tag field submits another.
  const [selectedTag, setSelectedTag] = useState(handle)
  const [typed, setTyped] = useState(handle)
  // "lookup" reads the URL's tag with no field showing; "field" and "found" render the step.
  const [byTag, setByTag] = useState<
    { kind: "off" } | { kind: "lookup" } | { kind: "field" } | { kind: "found"; found: Found }
  >({ kind: "off" })
  const [notice, setNotice] = useState<ByTagNotice>()
  const { busy, run } = useAsyncAction()
  const { gate, state: gateState, cancel: cancelGate } = useCeremonyGate()
  // `?choose=1`: the user asked for a different passkey, so no cached key answers and the browser
  // lists all of them.
  const chooser = params.get("choose") === "1"
  // A recovered-but-unnamed claim + its rebuilt account, threaded to the confirm step.
  const claimRef = useRef<EnteredClaim | undefined>(undefined)
  const accountRef = useRef<ObsidionAccount | undefined>(undefined)
  // Set instead of the two above when the confirm step names a reservation rather than a claim.
  const [reserved, setReserved] = useState<Reserved>()
  const lastAction = useRef<LastAction>({ kind: "enter" })

  // The running action. Starting another aborts it; so do the user's cancel and unmount. Every
  // continuation checks the controller it captured, so a late result changes nothing.
  const opRef = useRef<AbortController | undefined>(undefined)
  const startOp = () => {
    opRef.current?.abort()
    const op = new AbortController()
    opRef.current = op
    return op
  }
  const abortOp = () => opRef.current?.abort()
  useEffect(() => () => abortOp(), [])

  // A refusal is not an error to report, but it is a failed entry for the funnel.
  const refuse = (e: Error, action: Entry["action"] = "enter") => {
    fireEvent("action_failed", { action, code: failureCode(e) })
    setRefusal({ name: e.name, message: e.message, byTag: action === "enter:by-tag" })
  }
  const failByTag = (outcome: keyof typeof BY_TAG_FAILURE_CODES) =>
    fireEvent("action_failed", { action: "enter:by-tag", code: BY_TAG_FAILURE_CODES[outcome] })

  const claimRoute = (search: string) =>
    navigate(`/claim${search}`, { replace: true, ...(next ? { state: { next } } : {}) })
  // Zero-argument on purpose: it is handed straight to click handlers, which would otherwise pass
  // the event as the search string.
  const toClaim = () => claimRoute("")

  // The waitlist reports a position when it has one, and the wording only names it then.
  const queuedMessage = (position: number | null) =>
    `This passkey signed up and your tag is held for you${
      position === null ? "" : `. You're number ${position.toLocaleString()} in line`
    }. Pick it back up below to deposit and skip the queue.`

  // The account active when this screen opened.
  const previousStorageId = useRef(getActiveStorageId())
  // The account changed while this screen was open, or a commit on this page (possibly before it
  // opened, e.g. a signed-out page entering an account this browser holds) left the stores stale.
  const storesStale = () =>
    peekAuthService()?.recordsStale() === true ||
    (previousStorageId.current !== null && previousStorageId.current !== getActiveStorageId())

  /**
   * This screen again, for the account recovery just committed. The selected tag and the
   * destination come along, and `strict=1` when only that tag may name the claim; the chooser flag
   * does not, so the reloaded document opens from the cached key instead of asking for another
   * passkey.
   */
  const enterAgain = (entry: { tag: string; strict: boolean }) => {
    const carried = new URLSearchParams(params)
    carried.delete("choose")
    carried.delete("next")
    if (entry.tag) carried.set("handle", entry.tag)
    else carried.delete("handle")
    if (entry.strict) carried.set("strict", "1")
    else carried.delete("strict")
    if (next) carried.set("next", next)
    const query = carried.toString()
    return query ? `/enter?${query}` : "/enter"
  }

  // A name is required, not optional: an account without one has no route it can pay for, so it
  // never reaches the wallet at all.
  const finish = async (account: ObsidionAccount, entered: { handle: string; address: string }) => {
    setObsidionAccount(account)
    await saveWalletIdentity({ ...entered, claimedAt: Date.now() })
    // Replace: onboarding panes must never be back targets once in the wallet (useBack pops history).
    // A stashed inbound paylink claims on Home (ClaimLinkModal), not back on /link's split layout.
    navigate(peekClaimStash() ? "/" : next ?? "/", { replace: true })
  }

  /**
   * Whether this attempt forces a fresh ceremony past the cache. `?choose=1` sets it for the whole
   * visit; asking for the chooser sets it from then on, so a retry after a refusal still asks
   * rather than resolving the cache and returning the user to the account they are leaving. A ref,
   * not state: the action reads it in the same tick the chooser sets it, and every caller — the
   * arrival effect, the chooser, and the refusal card's retry — shares the one value.
   */
  const chooserRef = useRef(chooser)

  /**
   * Account-service's claims for a nameless account: any claim continues that signup under the tag
   * naming it — the attempt's own, or the one the user confirms. False when it holds none, for the
   * caller's usual outcome.
   */
  const resumeReservation = async (
    result: Unclaimed,
    entry: Entry,
    check: CampaignAnswer,
  ): Promise<boolean> => {
    let nameHashes: Hex[]
    try {
      nameHashes = await reservedNameHashes(result.bootstrap)
    } catch (e) {
      if (entry.op.signal.aborted) return true
      const { tag, action, l2Address } = entry
      lastAction.current = { kind: "nameless", result, entry: { tag, action, l2Address }, check }
      setRefusal({ name: "error", message: NETWORK_MESSAGE, committed: true })
      throw e
    }
    if (entry.op.signal.aborted) return true
    if (nameHashes.length === 0) return false
    const matched = entry.tag ? reservedTagMatch(nameHashes, result.ensDomain, entry.tag) : null
    if (matched) {
      claimRoute(`/${matched}?resume=1`)
      return true
    }
    claimRef.current = undefined
    accountRef.current = undefined
    setReserved({ nameHashes, ensDomain: result.ensDomain, tag: entry.tag })
    setByTag({ kind: "off" })
    setConfirming(true)
    return true
  }

  /** A nameless account's way on, once the campaign has answered. */
  const settleNameless = async (result: Unclaimed, entry: Entry, check: CampaignAnswer) => {
    // A campaign that knows the key decides. Otherwise — a key it never saw, or the gate off, where
    // "granted" is not its answer — account-service may hold the signup's claim. Test mode files
    // every claim under one shared keyId, so there it names no one.
    const campaignDecides = config.admissionGate && check.status !== "unknown"
    if (!campaignDecides && !config.accountServiceTestMode) {
      if (await resumeReservation(result, entry, check)) return
    }
    if (check.status === "unknown") {
      // A key the waitlist has never seen: an ordinary signup, not a resumption.
      toClaim()
    } else if (check.status === "unavailable") {
      setRefusal({ name: ADMISSION_UNAVAILABLE, message: "" })
    } else {
      // Through the queue or still in it: either way a tag is held, and the exit picks that
      // reservation back up rather than starting a signup from nothing.
      setRefusal(
        check.status === "granted"
          ? { name: GRANTED_REGISTRATION, message: "" }
          : { name: QUEUED_REGISTRATION, message: queuedMessage(check.queuePosition) },
      )
    }
  }

  /** The branches every sign-in result takes, whichever prompt produced it. */
  const settle = async (result: EnterResult, entry: Entry) => {
    // Recovery commits the account it found, which can move the storage pointer under record stores
    // this document has already loaded. There is no way to release them in place, so the document
    // is replaced as soon as that is known — before anything reads a record, and whether or not the
    // user cancelled meanwhile.
    if (storesStale()) {
      const hinted = entry.action === "enter:by-tag"
      location.assign(enterAgain({ tag: entry.tag, strict: hinted || strict }))
      return
    }
    // An entry is committed by the time it is reported, so it completes past a cancel too.
    if (result.entered) {
      await finish(result.account, { handle: result.handle, address: result.address })
      return
    }
    const live = () => !entry.op.signal.aborted
    if (!live()) return
    if (result.reason === "unknown") {
      if (entry.l2Address !== undefined) {
        // Pinning the same credential again would end the same way, so the failure is named.
        const diagnosis = diagnoseUnknown(result, entry.l2Address)
        failByTag(diagnosis)
        setRefusal({
          name: DIAGNOSIS_ROWS[diagnosis],
          message:
            diagnosis === "REGISTRY_UNANCHORED"
              ? `Your passkey reproduces @${entry.tag}'s account, but its record couldn't be confirmed. Try again.`
              : `This passkey's key doesn't reproduce @${entry.tag}'s account. Check the tag, or use the passkey you registered with.`,
          byTag: true,
        })
      } else {
        refuse(new NoWalletForPasskeyError(), entry.action)
      }
    } else if (result.reason === "confirm") {
      claimRef.current = result.claim
      accountRef.current = result.account
      setReserved(undefined)
      setByTag({ kind: "off" })
      setConfirming(true)
    } else {
      // A recovered account with no name has nothing to open — every route that moves money sits
      // behind a registered name — so the way on is always the signup. The waitlist is asked to
      // decide which of these is true, not whether to admit anyone, which is also why nothing
      // here reads which probe recognised the key.
      const check = await checkAdmission(
        result.bootstrap,
        result.account.getAddress().toString(),
        "enter",
        live,
      )
      if (!live() || check.status === "cancelled") return
      await settleNameless(result, entry, check)
    }
  }

  /** The ordinary sign-in: the browser's own prompt, or the cached key. */
  const enter = (): AbortController => {
    const op = startOp()
    const tag = selectedTag
    lastAction.current = { kind: "enter" }
    setRefusal(undefined)
    void run(async () => {
      let result: EnterResult
      try {
        result = await enterWithPasskey(obsidionWallet!, config, tag || undefined, {
          contractService: contractService!,
          gate,
          chooser: chooserRef.current,
          strictTag: strict,
          signal: op.signal,
        })
      } catch (e) {
        // Ended by the user's cancel or by unmount: whoever ended it navigated, or must not.
        if (op.signal.aborted || isGateCancelled(e)) return
        if (closedPrompt(e)) {
          fireEvent("action_failed", { action: "enter", code: "passkey_prompt_closed" })
          setRefusal({
            name: PASSKEY_NOT_OFFERED,
            message: "The prompt closed without a passkey for zk.money.",
          })
          return
        }
        if (isPasskeyPolicyError(e)) {
          refuse(e)
          return
        }
        // Reported, but the user stays: /claim would mint a second account for someone who has one.
        setRefusal({ name: "error", message: NETWORK_MESSAGE })
        throw e
      }
      await settle(result, { op, tag, action: "enter" })
    }, "enter")
    return op
  }

  /** The L1 read for `tag`: what was found replaces the field, anything else stays inline or cards. */
  const lookup = (tag: string) => {
    const op = startOp()
    lastAction.current = { kind: "lookup", tag }
    setSelectedTag(tag)
    setTyped(tag)
    setNotice(undefined)
    setRefusal(undefined)
    void run(
      async () => {
        let read: Awaited<ReturnType<typeof lookupPasskeyByTag>>
        try {
          read = await lookupPasskeyByTag(tag)
        } catch {
          if (op.signal.aborted) return
          failByTag("lookupFailed")
          setByTag({ kind: "field" })
          setNotice({ kind: "lookupFailed", tag })
          return
        }
        if (op.signal.aborted) return
        if (read.kind === "resolved") {
          fireEvent("passkey_by_tag_lookup_resolved", { more_keys: read.moreKeys })
          setByTag({
            kind: "found",
            found: { tag, candidate: read.candidate, l2Address: read.l2Address },
          })
          return
        }
        failByTag(read.kind)
        setByTag({ kind: "field" })
        if (read.kind === "notFound" || read.kind === "staleRollup") {
          setNotice({ kind: read.kind, tag })
        } else {
          setRefusal({
            name: NO_PASSKEY_RECORDED,
            message: `No passkey is recorded for @${tag} yet. Sign in on the device you registered on.`,
            byTag: true,
          })
        }
      },
      "enter:by-tag",
      "enter",
    )
  }

  /** The pinned sign-in for what the read found; opens on the "Sign in" tap. */
  const pinned = (target: Found) => {
    const op = startOp()
    lastAction.current = { kind: "pinned", ...target }
    setRefusal(undefined)
    void run(
      async () => {
        let result: EnterResult
        try {
          result = await enterWithPasskey(obsidionWallet!, config, target.tag, {
            contractService: contractService!,
            gate,
            hints: target.candidate,
            signal: op.signal,
          })
        } catch (e) {
          if (op.signal.aborted || isGateCancelled(e)) return
          if (closedPrompt(e)) {
            failByTag("promptClosed")
            setRefusal({
              name: PASSKEY_NOT_ON_DEVICE,
              message: `This device was asked for @${target.tag}'s passkey by name and didn't offer it.`,
              byTag: true,
            })
            return
          }
          if (e instanceof PasskeyMismatchError) {
            failByTag("wrongCredential")
            setRefusal({ name: e.name, message: e.message, byTag: true })
            return
          }
          if (isPasskeyPolicyError(e)) {
            refuse(e, "enter:by-tag")
            return
          }
          setRefusal({ name: "error", message: NETWORK_MESSAGE, byTag: true })
          throw e
        }
        await settle(result, {
          op,
          tag: target.tag,
          action: "enter:by-tag",
          l2Address: target.l2Address,
        })
      },
      "enter:by-tag",
      "enter",
    )
  }

  /**
   * A committed account's way on again, after its reservation lookup failed: no passkey prompt (the
   * sign-in's chooser flag would ask again) and no second campaign verify.
   */
  const settleNamelessAgain = (last: Extract<LastAction, { kind: "nameless" }>) => {
    const op = startOp()
    setRefusal(undefined)
    void run(
      () => settleNameless(last.result, { ...last.entry, op }, last.check),
      last.entry.action,
      "enter",
    )
  }

  const rerun = () => {
    const last = lastAction.current
    if (last.kind === "enter") enter()
    else if (last.kind === "lookup") lookup(last.tag)
    else if (last.kind === "nameless") settleNamelessAgain(last)
    else pinned(last)
  }

  /** "Find my passkey by tag": the selected tag is read at once; without one the field asks. */
  const findByTag = () => {
    setRefusal(undefined)
    if (selectedTag) {
      setByTag({ kind: "lookup" })
      lookup(selectedTag)
    } else {
      setTyped("")
      setByTag({ kind: "field" })
    }
  }

  // Once the wallet is ready. Restartable: StrictMode replays this effect, and only the replayed
  // invocation may complete, so each setup starts its own and the cleanup ends only that one.
  const walletReady = !!obsidionWallet && !!contractService
  useEffect(() => {
    if (!walletReady || mock) return
    const op = enter()
    return () => op.abort()
  }, [walletReady])

  const confirm = (typedTag: string) => {
    setError(undefined)
    if (reserved) {
      const matched = reservedTagMatch(reserved.nameHashes, reserved.ensDomain, typedTag)
      if (matched) claimRoute(`/${matched}?resume=1`)
      else setError(`Couldn't match that tag — @${typedTag} is not the tag this passkey reserved.`)
      return
    }
    let entered: ReturnType<typeof confirmTag>
    try {
      entered = confirmTag(claimRef.current!, typedTag)
    } catch (e) {
      setError(`Couldn't match that tag${e instanceof Error ? ` — ${e.message}` : ""}. Try again.`)
      return
    }
    void finish(accountRef.current!, entered).catch(() =>
      setError("Couldn't finish signing in. Try again."),
    )
  }

  // The user's cancel ends the attempt wherever it is — at the steps, past its prompt, or in the
  // writes that follow.
  const cancelSignIn = () => {
    abortOp()
    cancelGate()
    toClaim()
  }
  // The same for a committed account whose signup may hold a tag, where the signup picks it back up.
  const continueSignup = () => {
    abortOp()
    cancelGate()
    claimRoute("?resume=1")
  }
  // Back to an empty field; whatever was running for the last tag ends first.
  const differentTag = () => {
    abortOp()
    cancelGate()
    setRefusal(undefined)
    setNotice(undefined)
    setTyped("")
    setByTag({ kind: "field" })
  }

  const pill = (label: string, testId: string, onClick: () => void) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      data-testid={testId}
      onClick={onClick}
    >
      {label}
    </button>
  )

  // These two cards leave for a signup already begun rather than a new one: the tag is reserved
  // under this account's own key, and the claim server settles that when it is submitted.
  const resuming = refusal?.name === QUEUED_REGISTRATION || refusal?.name === GRANTED_REGISTRATION

  if (refusal && !confirming) {
    const notOffered = refusal.name === PASSKEY_NOT_OFFERED
    const causes =
      notOffered || refusal.name === PASSKEY_NOT_ON_DEVICE
        ? promptCauses(currentDevicePosture())
        : undefined
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <IosFloorNotice />
          <PasskeyRefusal
            error={refusal}
            onRetry={rerun}
            busy={busy}
            causes={causes}
            primary={
              notOffered
                ? { title: "Find my passkey by tag", onClick: findByTag, testId: "enter-by-tag" }
                : undefined
            }
            testId="enter-refused"
            retryTestId="enter-retry"
            exits={
              resuming ? (
                pill("Continue signing up", "enter-cancel", () => claimRoute("?resume=1"))
              ) : refusal.committed ? (
                <>
                  {pill("Continue signing up", "enter-continue", continueSignup)}
                  {pill("Cancel sign-in", "enter-cancel", cancelSignIn)}
                </>
              ) : (
                <>
                  {(refusal.name === "NoWalletForPasskeyError" ||
                    (refusal.name === "error" && !refusal.byTag)) &&
                    pill("Find my passkey by tag", "enter-by-tag", findByTag)}
                  {refusal.byTag &&
                    pill("Try a different tag", "enter-different-tag", differentTag)}
                  {pill("Cancel sign-in", "enter-cancel", cancelSignIn)}
                </>
              )
            }
          />
        </div>
      </InvitationChrome>
    )
  }

  if (gateState.kind === "awaiting-action" && !confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <GateStep state={gateState} onCancel={cancelSignIn} cancelLabel="Cancel sign-in" />
        </div>
      </InvitationChrome>
    )
  }
  if ((byTag.kind === "field" || byTag.kind === "found") && !confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <IosFloorNotice />
          <FindPasskeyByTagStep
            tag={typed}
            onTagChange={(value) => {
              setTyped(value)
              setNotice(undefined)
            }}
            busy={busy}
            notice={notice}
            found={byTag.kind === "found" ? byTag.found.tag : undefined}
            onLookup={lookup}
            onSignIn={() => byTag.kind === "found" && pinned(byTag.found)}
            onDifferentTag={differentTag}
            onCancel={cancelSignIn}
          />
        </div>
      </InvitationChrome>
    )
  }
  if (!confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <div className="ww-invite-spinner" data-testid="enter-passkey">
            <IosFloorNotice />
            {claimPending && (
              <p className="ww-paylink-summary__caption">Your payment is waiting to be claimed.</p>
            )}
            <OnboardingSpinnerBody
              label={
                byTag.kind === "lookup" ? "Finding your passkey..." : "Signing in with passkey..."
              }
              cancelLabel="Cancel sign-in"
              onCancel={cancelSignIn}
            />
          </div>
        </div>
      </InvitationChrome>
    )
  }
  return (
    <InvitationChrome>
      <InvitationStep
        initialHandle={selectedTag || undefined}
        busy={busy}
        onUnlock={() => {}}
        onCancelSignIn={cancelSignIn}
      />
      <>
        <ConfirmTagModal
          key={reserved ? "reserved" : "claimed"}
          initialHandle={reserved ? reserved.tag : selectedTag}
          submitTitle={reserved ? "Continue signing up" : undefined}
          error={error}
          onConfirm={confirm}
          onShowPasskeys={() => {
            setConfirming(false)
            setReserved(undefined)
            setError(undefined)
            chooserRef.current = true
            enter()
          }}
          onClose={reserved ? continueSignup : cancelSignIn}
        />
      </>
    </InvitationChrome>
  )
}
