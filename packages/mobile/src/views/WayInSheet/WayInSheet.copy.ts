import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import { copy as secondKey } from "../SecondKeySheet/SecondKeySheet.copy"

/**
 * The way in's words: the welcome screen's (src/views/WelcomeScreen/) and the sheets that rise over
 * it. `{tag}` is a tag without its @.
 */
export const copy = {
  welcomeBack: "Welcome back, @{tag}",
  logInLine: "Log in with the passkey on this phone",
  logInAs: "Log in as @{tag}",
  /** Welcome back's button that asks again, by how the phone checks its owner. */
  unlock: {
    faceID: "Unlock with Face ID",
    touchID: "Unlock with Touch ID",
    biometrics: "Unlock with fingerprint or face",
  } satisfies Record<UnlockMethod["kind"], string>,
  /** Welcome back's line after the person closed Face ID, or it didn't match them. */
  unlockLine: {
    faceID: "Unlock with Face ID, or log in with your passkey.",
    touchID: "Unlock with Touch ID, or log in with your passkey.",
    biometrics: "Unlock with fingerprint or face, or log in with your passkey.",
  } satisfies Record<UnlockMethod["kind"], string>,
  /** Welcome back's line after the phone's faces or fingers changed, which dropped its key. */
  relearnLine: {
    faceID: "Log in with your passkey once to unlock with Face ID again.",
    touchID: "Log in with your passkey once to unlock with Touch ID again.",
    biometrics: "Log in with your passkey once to unlock with fingerprint or face again.",
  } satisfies Record<UnlockMethod["kind"], string>,
  /** The welcome's tile after the phone ended the wallet twice while the account opened. */
  stopped: {
    title: "Your wallet stopped twice",
    body: "Log in with your passkey to open it again.",
  },
  /**
   * With the multi-passkey flow, a remembered account's phone key, which logs in with Face ID or a
   * fingerprint in place of its passkey. Choose an account names the key under its action as the
   * sign-up's ready card does.
   */
  phoneKey: {
    name: secondKey.ready.phoneKey,
    // Proposed copy, pending review (MOB-243): the action, on Welcome back's button and Choose an account's
    // row, by how the phone checks its owner.
    logIn: {
      faceID: "Log in with Face ID",
      touchID: "Log in with Touch ID",
      biometrics: "Log in with fingerprint or face",
    } satisfies Record<UnlockMethod["kind"], string>,
    // Proposed copy, pending review (MOB-243): what VoiceOver and TalkBack read for its row on Choose an
    // account, which starts with the row's own words.
    logInAs: {
      faceID: "Log in with Face ID as @{tag}",
      touchID: "Log in with Touch ID as @{tag}",
      biometrics: "Log in with fingerprint or face as @{tag}",
    } satisfies Record<UnlockMethod["kind"], string>,
  },
  /** Any passkey of the domain, on this phone or another device. */
  anotherPasskey: "Use another passkey",
  /** The accounts the phone remembers, the last used first. */
  accounts: {
    title: "Choose an account",
    line: "Accounts used on this phone",
    /**
     * Under the list, any passkey of the domain, as Use another passkey. On a one-account Welcome
     * back, the first run's Log in and Create an account in its place.
     */
    another: "Use another account",
  },
  /** Asked once, after a swipe showed Remove. */
  remove: {
    title: "Remove @{tag} from this phone?",
    body: "Your money stays in @{tag}'s account. To add it back, log in with its passkey.",
    // Proposed copy, pending review: with the multi-passkey flow, a key's add may be moving the
    // money to another account.
    bodySecondKey: "This doesn't close @{tag}'s account. To add it back, log in with its passkey.",
    confirm: "Remove",
    cancel: "Cancel",
  },
  /**
   * Proposed copy, pending review. Remove, a sign-up or another account's log-in, while a key's add
   * runs on @{tag}, the account whose add it is.
   */
  addRuns: {
    title: "@{tag} is still adding a key",
    body: "Log in as @{tag} and finish adding it first.",
    ok: "OK",
  },
  closed: "You closed the passkey prompt.",
  /** The title of the `passkey.noWallet` refusal; the line under it is the refusal's own words. */
  noWallet: "No wallet for this passkey",
  /**
   * Proposed copy, pending review. The passkey's account is still on the previous version of
   * zk.money, which only the web wallet upgrades.
   */
  notUpgraded: {
    title: "Upgrade your account",
    line: "Your account is on an old version of zk.money. Log in on the web to upgrade it. Once complete, log in here again.",
    open: "Open zk.money",
  },
  tryAgain: "Try again",
  /** The welcome's title and lead, on a phone that remembers no account. */
  title: "Money that moves privately",
  lead: "Send, receive and save. Your balance and activity are private by default.",
  logIn: "Log in",
  create: "Create an account",
  noPasskey: "No zk.money passkey on this phone",
  noPasskeyLine: "Use a passkey saved on another device, or create an account.",
  otherDevice: "Use another device",
  terms: "Terms and conditions",
  privacy: "Privacy policy",
  /** A build with no way to ask for a passkey. */
  unavailable: "This build can't ask for a passkey yet.",
  /** A development build that signs in with a test passkey's recorded answer. */
  testPasskey: "Development build: signs in with the test passkey.",
  /**
   * The passkey carries no @tag, as one made before zk.money wrote names into passkeys, so the
   * person types it once and the phone remembers it.
   */
  needsTag: {
    title: "Enter your @tag",
    line: "This passkey doesn't carry your @tag. Enter it once and this phone remembers it.",
    label: "Your @tag",
    placeholder: "yourtag",
    confirm: "Continue",
    checking: "Checking…",
    cancel: "Cancel",
    wrong: "That isn't this account's @tag.",
  },
  /** A sign-in whose request to the network got no answer. */
  offline: "Can't reach the network. Check your connection, then log in.",
  /** A sign-up that failed before the phone saved its passkey. */
  signUpFailed: "Account not created. Try again to create your account.",
  /** A sign-up that failed after the phone saved its passkey, which the next try reuses. */
  signUpSaved: "Account not finished. Your passkey is saved. Try again to finish your account.",
  /** Back to Welcome back from the first run the person chose there. */
  back: "Back",
  /** The demo's link, when the way in offers one in place of the hold on the title. */
  demo: "Try the demo",
  /** A Remove the page could not be asked for, which leaves the account's row. */
  unremoved: "Account not removed. Try again.",
  /** After a sign-out whose delete failed. */
  dataStayed:
    "Account data not removed. You're logged out, but the app couldn't remove the account's data from this phone.",
}
