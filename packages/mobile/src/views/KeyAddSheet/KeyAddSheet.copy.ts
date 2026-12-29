import addTracker from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import blocked from "@obsidion/wallet-features/backupPasskey/screens/BlockedScreen/BlockedScreen.copy"
import doneScreen from "@obsidion/wallet-features/backupPasskey/screens/DoneScreen/DoneScreen.copy"
import failedScreen from "@obsidion/wallet-features/backupPasskey/screens/FailedScreen/FailedScreen.copy"
import intro from "@obsidion/wallet-features/backupPasskey/screens/IntroScreen/IntroScreen.copy"
import type { EngineKeyAdd, KeyAddHold, KeyAddMove } from "@obsidion/mobile-engine/protocol"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import type { AddedKey, ChargedCopy, InlineCopy } from "../../logic/keyAdd/keyAdd"
import { copy as secondKey } from "../SecondKeySheet/SecondKeySheet.copy"

/** Whether the phone is an iPhone, by how it checks its owner. */
type Phone = UnlockMethod["kind"]

/** Words by the key the add makes, and for an add whose key the app can't name. */
type ByKey = Record<AddedKey | "unknown", string>

type Sheet = Extract<EngineKeyAdd, { screen: "failed" }>["sheet"]

const here = (phone: Phone) => (phone === "biometrics" ? "this phone" : "this iPhone")

// Not in the table: the failure sheet's title for a step on our side.
const notAdded = "We couldn't add your key"

// Proposed copy, pending review: P1.7 and P1.8 (ZKT-1002) and the web's add, and every string they lack.
export const copy = {
  title: {
    // Not in the table: P1.7's title, for a phone key.
    phoneKey: "Add a phone key",
    backupPasskey: intro.title,
    unknown: "Add a second key",
  } satisfies ByKey,
  /** P1.7's lead, by the key the add makes. */
  lead: (key: AddedKey, phone: Phone) =>
    key === "backupPasskey"
      ? "A backup passkey lets you get back into your account if you lose your sign-up passkey."
      : // Not in the table: P1.7's lead, for a phone key.
        `A phone key lets you get back into your account on ${here(
          phone,
        )} if you lose your sign-up passkey.`,
  takes: "Takes",
  takesValue: intro.timeValue,
  fee: "Network fee (estimate)",
  address: "Your address",
  changes: "Changes",
  links: "Open paylinks",
  linksValue: { one: "1 is cancelled", many: "{count} are cancelled" },
  note: "Your balance moves to the new address. Most of the wait is the network confirming your key.",
  approvals: "You'll approve 3 times",
  steps: (key: AddedKey) => [
    key === "backupPasskey" ? "1 · Save your backup passkey" : "1 · Set up your phone key",
    "2 · Approve it with your sign-up passkey",
    "3 · Approve the fee and the move",
  ],
  continue: intro.continue,
  cancel: "Cancel",
  tracker: {
    title: {
      // Not in the table: P1.8's title, for a phone key.
      phoneKey: "Adding a phone key",
      backupPasskey: addTracker.label,
      unknown: "Adding a second key",
    } satisfies ByKey,
    progress: addTracker.progress,
    saved: { phoneKey: "Phone key saved", backupPasskey: addTracker.saved, unknown: "Key saved" },
    savedOnKey: doneScreen.securityKey,
    savedIn: addTracker.savedIn,
    phoneKeyPlace: secondKey.ready.phoneKeyPlace,
    /** The rows after the first: each row's words before, during and after its step. */
    rows: {
      approve: { next: addTracker.pay, done: addTracker.approvedAndPaid },
      wait: { next: addTracker.wait, now: addTracker.waiting, done: addTracker.confirmed },
      move: { next: addTracker.move, now: addTracker.moving },
    },
    left: "About {minutes} min left",
    delayed: addTracker.delayed,
    automatic: addTracker.automatic,
    note: "The rest continues while zk.money is open. If you leave, it picks up when you come back.",
    /** The button for the step the person's tap runs next. */
    ask: {
      approve: "Approve",
      fund: addTracker.pay,
      move: "Approve the move",
      retry: addTracker.tryAgain,
    },
    /** A step that failed, inline on the tracker. Not in the table, except `declined`. */
    inline: {
      "declined": addTracker.closed,
      "savings-moving": "You have a Savings move on its way. Your key is added once it lands.",
      "savings-unread": "We're still reading your Savings. Try again in a moment.",
      "funding-open": "Your payment is on its way. Check again in a moment.",
      "not-cancellable": "Adding your key can't stop now. Your payment may be on its way.",
      "other": "That step didn't go through. Try again.",
    } satisfies InlineCopy,
  },
  held: {
    title: blocked.title,
    lead: "Take care of these first, then come back to add your second key.",
    holds: {
      firstPasskey: {
        label: "Log in with your sign-up passkey",
        detail: "Only your sign-up passkey can add a key.",
      },
      registered: blocked.registered.finishing,
      route: { label: "Adding a key isn't available right now", detail: "Try again later." },
      savings: { label: blocked.savings.label, detail: blocked.savings.detail },
      withdrawal: { label: blocked.withdrawal.label, detail: blocked.withdrawal.detail },
      link: {
        label: blocked.link.cancel.label,
        detail: "Adding a key can't take it back for you.",
      },
      balance: { label: blocked.balance.label, detail: blocked.balance.detail },
      pieces: { label: blocked.pieces.label, detail: "It's in too many small pieces." },
      synced: blocked.synced,
      uses: blocked.uses,
    } satisfies Record<KeyAddHold["kind"], { label: string; detail: string }>,
    check: "Check again",
  },
  unreadable: "We couldn't read your account.",
  /** A step that failed, by the web's failure sheet it gets. Not in the table. */
  failed: {
    closed: {
      title: "The prompt was closed",
      lead: "Your key wasn't added. Try again when you're ready.",
    },
    refused: { title: "This passkey can't be your backup", lead: "Your key wasn't added." },
    changed: {
      title: "Your keys changed on another device",
      lead: "Check your keys, then start again.",
    },
    failed: { title: notAdded, lead: "Something went wrong on our side. Try again in a moment." },
    fees: {
      title: failedScreen.fees.title,
      lead: "A new key costs more than usual right now. Try again a bit later.",
    },
    damaged: {
      title: notAdded,
      lead: "This attempt's record is damaged. Start over to add your key.",
    },
    mismatch: {
      title: notAdded,
      lead: "Your passkey doesn't match the key this phone recorded for it. Log out, then log in again.",
    },
  } satisfies Record<Sheet, { title: string; lead: string }>,
  /** A failed step's buttons, by what they do. Not in the table, except Try again. */
  moves: {
    retry: addTracker.tryAgain,
    back: "Go back",
    cancel: "Stop adding",
    keys: "Check my keys",
    check: addTracker.tryAgain,
    close: addTracker.close,
  } satisfies Record<Exclude<KeyAddMove, "report">, string>,
  otherPlace: failedScreen.otherPlace,
  startOver: failedScreen.startOver,
  // Not in the table: a backup passkey the phone saved that the account never lists.
  leftover:
    "The passkey stays where it was saved but doesn't open this account. You can delete it there.",
  /** What a failure did to the person's money, only where it could have moved. Not in the table. */
  charged: {
    yes: "The network fee was charged.",
    no: "Nothing was charged.",
    unmoved: "Your balance didn't move.",
  } satisfies ChargedCopy,
  /** Not in the table: dropping a saved attempt, before it does. */
  stop: {
    title: "Stop adding your key?",
    lead: (key: AddedKey | undefined, phone: Phone) =>
      key === "phoneKey"
        ? `The phone key stays on ${here(
            phone,
          )} but won't open your account. If you add a phone key again, a new one takes its place.`
        : key === "backupPasskey"
        ? "The backup passkey stays where you saved it but won't open your account. You can delete it there."
        : "The key you made won't open your account. You can start again later.",
    keep: "Keep adding",
    stop: "Stop adding",
  },
  tryAgain: addTracker.tryAgain,
  close: addTracker.close,
  done: {
    title: doneScreen.title,
    lead: (key: AddedKey | undefined, phone: Phone) =>
      key === "backupPasskey"
        ? "If you lose your sign-up passkey, your backup passkey opens your account."
        : key === "phoneKey"
        ? `If you lose your sign-up passkey, ${here(phone)} still opens your account.`
        : "Your account has 2 keys. If you lose access to one, the other still opens your account.",
    cost: doneScreen.cost,
    done: doneScreen.done,
  },
  // Not in the table: the add stopped after its fee went out, and the app doesn't get it back.
  recovery: {
    held: {
      title: "Your money is held",
      lead: "Adding your key stopped after you paid, and the app can't return this money to your balance.",
    },
    sent: { title: "Your money is on its way back", lead: "It goes back to your balance." },
    recovered: { title: "Your money is back", lead: "It's in your balance again." },
  },
  /** The add's row on Account protection while it runs. */
  row: { waiting: "Waiting for your approval", failed: "Stopped", done: "Done" },
}
