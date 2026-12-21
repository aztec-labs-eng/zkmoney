import type {
  ChosenTag,
  OnboardingKeys,
  RouteRefusal,
  TicketSignupAttempt,
} from "@obsidion/front-core/headless"
import type { NameClaimResponse } from "@obsidion/core/types"
import type { StoredInvite } from "../invite/inboundInvite"
import type { TicketActivation } from "../paylink/ticketContinuation"
import type { SignupStage } from "./tagClaim"
import type { CreateRefusal, CreateTypes } from "./createFailure"

export type Step =
  | "invite"
  | "tag"
  | "terms"
  | "create"
  | "ready"
  | "backup"
  | "accountReady"
  | "claim"
  | "pending"

/** Where a signup's passkey lives, for the passkey-ready card. */
export interface SignupPasskey {
  /** The authenticator's id, which names its password manager where it reports one. */
  aaguid?: string
  securityKey: boolean
  /** It lives on one device: no copy syncs anywhere. Absent where nothing recorded says. */
  deviceBound?: boolean
}

/** Why the invitation shows a notice: the copy is the view's. */
export type InviteNote =
  | { kind: "taken"; handle: string }
  | { kind: "unverified"; error: unknown }
  | { kind: "drawFailed" }
  | { kind: "refused"; error: unknown }
  | { kind: "failed" }

/** What the pending step says under its sheet. */
export type PendingNote =
  | { kind: "mismatch" | "notOffered" | "ticketPaused" | "ticketRefused" }
  | { kind: "ticketHold"; state: TicketActivation["state"]; tag: string }

export interface SignupState<P extends CreateTypes = CreateTypes> {
  step: Step
  handle: string
  /** How the tag came: drawn, paid for, or a past user's grant. A drawn or granted one is free. */
  route?: ChosenTag["route"]
  chosenTag?: string
  pickingName: boolean
  inviteBusy: boolean
  inviteNote?: InviteNote
  /** The invite link's code this device kept, read once when the screen opened. */
  invite?: StoredInvite
  modalBusy: boolean
  busyPhase: "passkey" | "claim"
  signupStage?: SignupStage
  creationWarning?: string
  /** What failed in the sheet, for the view's message: a passkey, a claim or an entry. */
  modalError?: { kind: "passkey" | "claim" | "enter"; error: unknown }
  modalRefusal?: CreateRefusal<P>
  /** The pending step's commands running, and the stage the latest one reached. */
  busy: number
  busyStage?: "checking" | "passkey" | "claiming"
  retrying: boolean
  note?: PendingNote
  pendingRefusal?: RouteRefusal
  checkedAt?: number
  reading: boolean
  /** An identity save failed: only the user's retry enters. */
  entryFailed: boolean
  /** The claim was sent and the signup entered: its end is the bell's to report. */
  claimLeft: boolean
  /** The claim a live signup just returned: the deposit panel's deadline and waiver. */
  freshClaim?: NameClaimResponse
  /** The account the pending step watches, kept after its record closes. */
  oxideAccount?: string
  ticketAttempt: TicketSignupAttempt | null
  keys?: OnboardingKeys
  address?: string
  /** The account this tab's ceremony created, as against one it signed back in to. */
  created?: string
  /** The keys came from the pending step's recovery, not a live signup. */
  recovered: boolean
  /** The sign-up passkey this tab created, once the passkey-ready card shows it. */
  rootPasskey?: SignupPasskey
  backupPasskey?: SignupPasskey
  backupBusy?: boolean
  /** Why the backup the user just made was refused; the picker shows it. */
  backupRefused?: SignupBackupRefusal
  /**
   * The backup the user just made was refused for anything else: the refusal card shows. On the
   * passkey-ready card, why the backup the account already has was refused.
   */
  backupRefusal?: RouteRefusal
}

/**
 * A backup the sign-up can't take: one in the sign-up passkey's own manager, or one whose credential
 * id is longer than a backup key can carry.
 */
export type SignupBackupRefusal = "same-manager" | "credential-too-long"

export type SignupEvent<P extends CreateTypes = CreateTypes> =
  | { type: "to"; step: Step }
  | { type: "checking"; handle: string }
  | { type: "checked"; taken: boolean }
  /** The tag field changed: a note about the tag it held no longer applies. */
  | { type: "typed" }
  | { type: "inviteFailed"; note?: InviteNote }
  | { type: "inviteSettled" }
  | { type: "settled"; route?: ChosenTag["route"]; handle: string; chosen?: string }
  | { type: "picking"; open: boolean }
  | { type: "creating"; keepWarning: boolean }
  | { type: "claiming" }
  | { type: "stage"; stage?: SignupStage }
  | { type: "keys"; keys?: OnboardingKeys; address?: string; created?: string; recovered: boolean }
  | { type: "claimed"; account: string; claim?: NameClaimResponse }
  | { type: "claimFailed"; error: unknown }
  | { type: "createFailed"; refusal?: CreateRefusal<P>; error?: unknown; toCreate?: boolean }
  | { type: "opEnded" }
  | { type: "cancelled"; toTerms: boolean }
  | { type: "steered"; note?: InviteNote; step: Step }
  | { type: "warning"; warning?: string }
  | { type: "resumed"; account: string; handle: string }
  | { type: "followed"; account: string }
  | { type: "ticketAttempt"; attempt: TicketSignupAttempt | null; error?: unknown }
  | { type: "busy"; delta: 1 | -1 }
  | { type: "busyStage"; stage?: SignupState["busyStage"] }
  | { type: "retrying"; on: boolean }
  | { type: "note"; note?: PendingNote }
  | { type: "pendingRefusal"; refusal?: RouteRefusal }
  | { type: "checkedAt"; at: number }
  | { type: "reading"; on: boolean }
  | { type: "entry"; failed: boolean }
  | { type: "claimLeft"; left: boolean }
  | { type: "passkeyReady"; passkey: SignupPasskey }
  | { type: "backupPick" }
  | { type: "backupBusy"; on: boolean }
  | { type: "backupRefused"; refusal: SignupBackupRefusal }
  | { type: "backupAdded"; passkey: SignupPasskey }
  | { type: "backupFailed"; error: unknown }
  | { type: "backupRefusal"; refusal: RouteRefusal }
  /** A backup the account already has was refused: the passkey-ready card shows why. */
  | { type: "existingBackupRefused"; refusal: RouteRefusal }
  /** `step` is where the screen goes next, so a sheet that stays up never closes between. */
  | { type: "accountDropped"; step?: Step }

const OP_ENDED = { modalBusy: false, busyPhase: "passkey" } as const

/** The signup screen's one state change. */
export function signupTransition<P extends CreateTypes>(
  s: SignupState<P>,
  e: SignupEvent<P>,
): SignupState<P> {
  switch (e.type) {
    case "to":
      return { ...s, step: e.step }
    case "checking":
      return { ...s, handle: e.handle, inviteBusy: true, inviteNote: undefined }
    case "typed":
      return s.inviteNote ? { ...s, inviteNote: undefined } : s
    case "checked":
      if (e.taken)
        return { ...s, inviteBusy: false, inviteNote: { kind: "taken", handle: s.handle } }
      // Keys from a cancelled ceremony that completed anyway claim without a second click.
      return s.keys
        ? { ...s, inviteBusy: false, step: "create", modalBusy: true, busyPhase: "claim" }
        : { ...s, inviteBusy: false, step: "terms" }
    case "inviteFailed":
      return { ...s, inviteBusy: false, inviteNote: e.note }
    case "inviteSettled":
      return { ...s, inviteBusy: false }
    case "settled":
      return {
        ...s,
        route: e.route,
        handle: e.handle,
        chosenTag: e.chosen,
        pickingName: false,
        inviteNote: undefined,
      }
    case "picking":
      return { ...s, pickingName: e.open }
    case "creating":
      return {
        ...s,
        modalError: undefined,
        modalRefusal: undefined,
        modalBusy: true,
        busyPhase: "passkey",
        creationWarning: e.keepWarning ? s.creationWarning : undefined,
      }
    case "claiming":
      return {
        ...s,
        modalError: undefined,
        modalRefusal: undefined,
        modalBusy: true,
        busyPhase: "claim",
        signupStage: undefined,
      }
    case "stage":
      return { ...s, signupStage: e.stage }
    case "keys":
      return {
        ...s,
        keys: "keys" in e ? e.keys : s.keys,
        address: e.address ?? s.address,
        created: e.created ?? s.created,
        recovered: e.recovered,
      }
    case "claimed":
      return { ...s, oxideAccount: e.account, freshClaim: e.claim ?? s.freshClaim }
    case "claimFailed":
      return { ...s, step: "claim", modalError: { kind: "claim", error: e.error } }
    case "createFailed":
      return {
        ...s,
        ...(e.toCreate ? { step: "create" as const } : {}),
        modalRefusal: e.refusal ?? s.modalRefusal,
        modalError: e.error === undefined ? s.modalError : { kind: "passkey", error: e.error },
      }
    case "opEnded":
      return { ...s, ...OP_ENDED }
    case "cancelled":
      return { ...s, ...OP_ENDED, step: e.toTerms ? "terms" : s.step }
    case "steered":
      return { ...s, ...OP_ENDED, modalRefusal: undefined, inviteNote: e.note, step: e.step }
    case "warning":
      return { ...s, creationWarning: e.warning }
    case "resumed":
      return { ...s, oxideAccount: e.account, handle: e.handle, recovered: true, step: "pending" }
    case "followed":
      return { ...s, oxideAccount: e.account }
    case "ticketAttempt":
      return e.error === undefined
        ? { ...s, ticketAttempt: e.attempt }
        : {
            ...s,
            ticketAttempt: e.attempt,
            modalRefusal: undefined,
            modalError: { kind: "enter", error: e.error },
            step: "create",
          }
    case "busy":
      return { ...s, busy: s.busy + e.delta }
    case "busyStage":
      return { ...s, busyStage: e.stage }
    case "retrying":
      return { ...s, retrying: e.on }
    case "note":
      return { ...s, note: e.note }
    case "pendingRefusal":
      return { ...s, pendingRefusal: e.refusal }
    case "checkedAt":
      return { ...s, checkedAt: e.at }
    case "reading":
      return { ...s, reading: e.on }
    case "entry":
      return { ...s, entryFailed: e.failed }
    case "claimLeft":
      return { ...s, claimLeft: e.left, ...(e.left ? { modalBusy: false } : {}) }
    case "passkeyReady":
      return { ...s, ...OP_ENDED, step: "ready", rootPasskey: e.passkey }
    case "backupPick":
      return {
        ...s,
        step: "backup",
        backupRefused: undefined,
        backupRefusal: undefined,
        modalError: undefined,
      }
    case "backupBusy":
      return {
        ...s,
        backupBusy: e.on,
        ...(e.on
          ? { backupRefused: undefined, backupRefusal: undefined, modalError: undefined }
          : {}),
      }
    case "backupRefused":
      return { ...s, step: "backup", backupRefused: e.refusal }
    case "backupRefusal":
      return { ...s, step: "backup", backupRefusal: e.refusal }
    case "existingBackupRefused":
      return { ...s, backupRefusal: e.refusal }
    case "backupAdded":
      return { ...s, step: "accountReady", backupPasskey: e.passkey }
    case "backupFailed":
      return { ...s, modalError: { kind: "passkey", error: e.error } }
    case "accountDropped":
      return {
        ...s,
        ...OP_ENDED,
        step: e.step ?? "invite",
        keys: undefined,
        address: undefined,
        created: undefined,
        recovered: false,
        rootPasskey: undefined,
        backupPasskey: undefined,
        backupRefused: undefined,
        backupRefusal: undefined,
        modalError: undefined,
        modalRefusal: undefined,
      }
  }
}
