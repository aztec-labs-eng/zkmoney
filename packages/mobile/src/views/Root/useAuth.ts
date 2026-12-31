import type { BackupPlace, EngineFailure, PasskeyAssertion } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type {
  EngineClient,
  RememberedAccount,
  WalletState,
} from "../../logic/engineClient/engineClient"
import { addHolds } from "../../logic/keyAdd/keyAdd"
import { routeNote, signInRoute } from "../../logic/passkey/passkey"
import { passkeyChoices, type Choosing } from "../../logic/passkeyChoice/passkeyChoice"
import { screenFor } from "../../logic/screen/screen"
import { secondKeyOffer, secondKeyView, type PickedKey } from "../../logic/secondKey/secondKey"
import {
  afterPost,
  asking,
  IDLE,
  keptDue,
  NO_LOSSES,
  registeredTag,
  rememberedTag,
  phoneKeyGone,
  phoneKeyOf,
  type PhoneKeys,
  settle,
  stoppedAsking,
  unlocked,
  type KeptTurn,
} from "../../logic/signIn/signIn"
import { afterSignOut, lostByLogOut, SIGNED_IN } from "../../logic/signOut/signOut"
import {
  afterSignUp,
  closable,
  OFFERED,
  reach,
  trying,
  type SignUp,
} from "../../logic/signUp/signUp"
import { askingOf, walletFirst, type KeptMissed } from "../../logic/walletFirst/walletFirst"
import { wayIn } from "../../logic/wayIn/wayIn"
import { alertAddRuns } from "../WelcomeScreen/WelcomeScreen"

/** What signing in and out changes of the pages Root shows. */
interface Pages {
  showAccounts(): void
  /** Shows the tab the bar is on, with no page over it. */
  backToTab(): void
  /** Closes the open sheet, unless it is the pay sheet, which outlives the account. */
  closeSheet(): void
  closeScanner(): void
}

export type Auth = ReturnType<typeof useAuth>

interface Options {
  engine: EngineClient
  state: WalletState | undefined
  /** The launch may ask the remembered account's passkey by itself. */
  askEarly: boolean
  testPasskey?: PasskeyAssertion
  softwarePasskeys?: boolean
  pages: Pages
}

/**
 * Signing in, signing up and logging out: where each stands, what the welcome and its sheets show
 * of it, and what their buttons do.
 */
export function useAuth({
  engine,
  state,
  askEarly,
  testPasskey,
  softwarePasskeys,
  pages,
}: Options) {
  const remembered = useSyncExternalStore(engine.subscribe, engine.getRemembered)
  /** The last account used: the launch asks its passkey, and the phone may keep its Face ID copy. */
  const last = remembered[0]
  const [signIn, setSignIn] = useState(IDLE)
  /** The passkey ids of the remembered accounts whose phone key can log in, read of the phone. */
  const [phoneKeyIds, setPhoneKeyIds] = useState<readonly string[]>([])
  /** The passkey ids of the accounts whose phone key opened nothing since the last sign-in. */
  const [phoneKeysGone, setPhoneKeysGone] = useState<readonly string[]>([])
  /** When the sign-in whose @tag the app answered by itself was asked, so it answers once. */
  const answeredTag = useRef<number>(undefined)
  /** The launch may still ask the remembered account's passkey by itself: until anything signs in or out. */
  const [mayAskEarly, setMayAskEarly] = useState(askEarly)
  const askedEarly = useRef(false)
  /** The kept account's turn on this page: the launch's page, and each one iOS or Android replaced. */
  const [keptTurn, setKeptTurn] = useState<KeptTurn>("due")
  /** Why Face ID or a fingerprint didn't open the kept account, until one signs in or out. */
  const [missed, setMissed] = useState<KeptMissed["kind"]>()
  /** The pages iOS or Android ended while the kept account opened, and the page's last post. */
  const [losses, setLosses] = useState(NO_LOSSES)
  const posted = useRef(state)
  const [signOut, setSignOut] = useState(SIGNED_IN)
  /** The sign-up, from Create an account until its account opens or the person leaves it. */
  const [signUp, setSignUp] = useState<SignUp>()
  /** The second key the sign-up's person picked, being added, then its ready card until Done. */
  const [pickedKey, setPickedKey] = useState<PickedKey>()
  /** Why the sign-up's last second key didn't go on, until the next pick. */
  const [keyFailure, setKeyFailure] = useState<EngineFailure>()
  /** Where this phone can create a backup passkey, which its OS version decides. */
  const [backupPlaces] = useState(() => engine.backupPasskeyPlaces())
  /** The person chose another account on a one-account Welcome back, until an account opens. */
  const [elsewhere, setElsewhere] = useState(false)
  /** The remembered account whose passkeys Log in lists, until the person picks one or a way in starts. */
  const [choosing, setChoosing] = useState<Choosing>()
  const signedIn = screenFor(state).name === "home"
  if (signedIn && mayAskEarly) setMayAskEarly(false)
  if (signedIn && elsewhere) setElsewhere(false)
  if (signedIn && choosing) setChoosing(undefined)
  const reached = signUp && reach(signUp, state?.signUp?.step)
  if (reached !== signUp) setSignUp(reached)
  const route = signInRoute(engine.passkeyDomain, state?.network, testPasskey, softwarePasskeys)
  const note = routeNote(state?.network, route)
  // Nothing signs in before the page names its network, so the ask, and the welcome's buttons, wait
  // for the page's first state.
  const askingSoon =
    mayAskEarly && !!last && !state?.account && (!state || route?.kind === "prompt")
  const autoTag = rememberedTag(state?.signIn, signIn, remembered)
  const method = engine.unlockMethod()
  // The phone opens the account it kept with Face ID or a fingerprint, or is about to by itself.
  const unlocking =
    keptTurn === "opening" ||
    (keptTurn === "due" && !!last && engine.keepsAccount() && !stoppedAsking(losses))
  const way = wayIn(state, signIn, Date.now())
  // The phone's keys are read again whenever the welcome may show and the remembered accounts change.
  const welcoming = !state?.account
  useEffect(() => {
    if (!welcoming || remembered.length === 0) return
    let current = true
    void engine.phoneKeySignIns().then((ids) => current && setPhoneKeyIds(ids))
    return () => {
      current = false
    }
  }, [engine, welcoming, remembered])
  // Log in offers each phone key that can log in beside the account's passkeys. The phone lists none
  // without the multi-passkey flow.
  const phoneKeys: PhoneKeys = {
    method,
    unlockOn: state?.prefs?.biometricUnlock !== false,
    ready: phoneKeyIds,
    gone: phoneKeysGone,
  }
  const page = walletFirst(way, remembered, {
    // Nothing signs in while a sign-out deletes the account's data: the welcome waits for the page.
    posted: !!state && !signOut.deleting,
    asking: askingOf(signIn, signUp, remembered, unlocking ? method?.kind : undefined, askingSoon),
    answering: !!autoTag,
    unlock: missed && method && { kind: missed, method: method.kind },
    signUp,
    elsewhere,
  })

  const offered = !!signUp
  const paged = !!state
  useEffect(() => {
    // The page reports the first Create an account as a sign-up's start, once per page, so a page
    // iOS or Android replaced during the sign-up hears it again.
    if (offered && paged) void engine.request("signUpOffered", null)
  }, [engine, offered, paged])

  /**
   * Once the passkey answers, a sign-in or a sign-up shows the rest of its way in on Accounts,
   * where its account lands. A passkey that carries no @tag first asks for it over the welcome.
   */
  const toAccounts = () => {
    pages.showAccounts()
    pages.closeSheet()
    pages.closeScanner()
    // The notice that the last sign-out left data behind stays until an account signs in.
    setSignOut(({ dataStayed }) => ({ ...SIGNED_IN, ...(dataStayed && { dataStayed }) }))
  }

  /**
   * Whether a key's add on another account than `tag`'s, or on any account when none is named,
   * holds the way in, which then says so.
   */
  const heldByAdd = (tag?: string) => {
    const on = addHolds(state?.addRunsOn, tag)
    if (on !== undefined) alertAddRuns(on)
    return on !== undefined
  }

  /**
   * A log-in can't start: the build can't sign in, a sign-out deletes data, a passkey or Face ID is
   * asked, or a sign-up runs that the person can't leave.
   */
  const logInBlocked = () =>
    !route ||
    signOut.deleting ||
    signIn.busy ||
    keptTurn === "opening" ||
    (!!signUp && !closable(signUp))

  /**
   * With `credentialId`, the remembered account's passkey alone, or its phone key with `phoneKey`;
   * without, any passkey of the domain. A sign-up the person may leave gives way to it, and one
   * whose account the page holds keeps it. A phone key that opens nothing leaves the account to its
   * passkey until an account signs in.
   */
  const onSignIn = async (credentialId?: string, phoneKey?: true) => {
    if (!route || logInBlocked()) return
    setSignUp(undefined)
    setChoosing(undefined)
    setMayAskEarly(false)
    const asked = asking(Date.now(), credentialId, phoneKey)
    const keyOf = asked.phoneKey && credentialId
    setSignIn(asked)
    toAccounts()
    const reply = keyOf
      ? await engine.signInWithPhoneKey(keyOf)
      : route.kind === "recorded"
      ? await engine.request("signIn", route.answer)
      : await engine.signInWithPasskey(credentialId)
    if (reply?.ok) {
      setSignOut(SIGNED_IN)
      setMissed(undefined)
      setPhoneKeysGone([])
    }
    if (keyOf && phoneKeyGone(reply)) setPhoneKeysGone((gone) => [...gone, keyOf])
    setSignIn((current) => settle(current, asked, reply))
  }

  /**
   * Logs in as a remembered account. One with several keys, passkeys or a phone key on this phone,
   * lists them in a sheet first, and the one the person picks is asked for alone. One with a single
   * passkey asks for it at once.
   */
  const onLogIn = (account: RememberedAccount | undefined) => {
    if (logInBlocked()) return
    const choices =
      account &&
      passkeyChoices(
        account,
        engine.securityKeyPasskeys(),
        phoneKeyOf(account, phoneKeys, account === last && !!missed),
      )
    if (account && choices) setChoosing({ tag: account.tag, choices })
    else void onSignIn(account?.credentialId)
  }

  const onChoose = (credentialId: string, phoneKey?: true) => {
    setChoosing(undefined)
    void onSignIn(credentialId, phoneKey)
  }

  /**
   * Asks Face ID or a fingerprint, and opens the account the phone kept without its passkey. A
   * key that opens nothing leaves the way in to the passkey, as if none was kept. The person's
   * choice of their passkey asks for it at once. A closed check, or a key that no longer opens,
   * waits on Welcome back, which says so.
   */
  const onReopen = async () => {
    if (signOut.deleting || signIn.busy || signUp?.busy || keptTurn === "opening") return
    setChoosing(undefined)
    setKeptTurn("opening")
    setMissed(undefined)
    const opening = await engine.openKeptAccount()
    setKeptTurn("over")
    switch (opening.outcome) {
      case "opened":
        // Also a reply the page never sent, because the phone ended it while the account opened.
        setLosses((current) => unlocked(current, Date.now()))
        if (!opening.reply.ok) return
        // The reply may land before the state that holds the account: no passkey is asked for it.
        setMayAskEarly(false)
        setSignOut(SIGNED_IN)
        return
      case "fallback":
        askedEarly.current = true
        if (last) void onSignIn(last.credentialId)
        return
      case "cancelled":
      case "invalidated":
        setMayAskEarly(false)
        setMissed(opening.outcome)
        return
      case "none":
        return
    }
  }

  /**
   * Creates an account: the page draws its @tag, the phone saves a passkey for it, and the page
   * opens the account and claims the tag. The welcome holds until the passkey is saved, then
   * Accounts says the account is being created, and its setup card then offers Add money for the
   * first deposit, which registers the tag, and so does Receive. A try that failed goes on from
   * where it stopped.
   */
  const onSignUp = async () => {
    const from = signUp ?? OFFERED
    if (from.busy || route?.kind !== "prompt" || signOut.deleting) return
    if (signIn.busy || keptTurn === "opening" || heldByAdd()) return
    setChoosing(undefined)
    setMayAskEarly(false)
    setKeptTurn("over")
    setMissed(undefined)
    setSignIn(IDLE)
    toAccounts()
    setSignUp(trying(from))
    // The sign-up funnel starts at the first Create an account, which the page hears before it.
    if (!signUp) await engine.request("signUpOffered", null)
    setKeyFailure(undefined)
    // Once the passkey is saved, the phone offers the second keys it can add beside it.
    const reply = await engine.requestCreating(
      "signUp",
      secondKeyOffer(engine.phoneKeyAvailable(), backupPlaces),
    )
    if (!reply.ok) {
      setSignUp((current) => current && afterSignUp(current, reply.failure))
      // The account isn't ready after all: the welcome says why.
      setPickedKey(undefined)
      return
    }
    setSignUp(undefined)
    setSignOut(SIGNED_IN)
  }

  /**
   * The sign-up's second key: the phone makes a phone key, with one Face ID glance or fingerprint,
   * or creates a backup passkey `where` the person picked, and the page seals the account's key to
   * it. A closed prompt leaves the choice up as it was.
   */
  const onSecondKey = async (where?: BackupPlace) => {
    if (pickedKey) return
    const { passkey } = state?.signUp ?? {}
    const picked = { ...(passkey && { passkey }), ...(where && { where }) }
    setKeyFailure(undefined)
    setPickedKey({ ...picked, added: false })
    const reply = where
      ? await engine.requestBackupPasskey("signUpAction", { action: "backupPasskey", where })
      : await engine.requestPhoneKey("signUpAction", { action: "phoneKey" })
    const backup = reply.ok && reply.value
    setPickedKey(reply.ok ? { ...picked, added: true, ...(backup && { backup }) } : undefined)
    if (!reply.ok && reply.failure.code !== "aborted") setKeyFailure(reply.failure)
  }
  const secondKey =
    signUp?.busy || pickedKey
      ? secondKeyView(state?.signUp, pickedKey, keyFailure, !!state?.account, backupPlaces)
      : undefined

  useEffect(() => {
    const before = posted.current
    posted.current = state
    if (before !== state) setLosses((current) => afterPost(current, before, state, Date.now()))
  }, [state])

  useEffect(() => {
    // A page iOS or Android replaced holds no account, and the kept one opens on it again.
    if (!state && keptTurn === "over" && !signOut.leaving) setKeptTurn("due")
    if (!keptDue(keptTurn, state, signIn)) return
    if (!engine.keepsAccount()) {
      setKeptTurn("over")
      return
    }
    // Each try ended the page while the account opened, so another would only ask Face ID again.
    if (stoppedAsking(losses)) {
      setKeptTurn("over")
      setMissed("stopped")
      void engine.request("reportPageLoss", { losses: losses.count })
      return
    }
    void onReopen()
  })

  useEffect(() => {
    if (!askingSoon || !state || !last || askedEarly.current || keptTurn !== "over") return
    askedEarly.current = true
    void onSignIn(last.credentialId)
  })

  // A new account's @tag has registered, so the way in lists it with the others from now on.
  useEffect(() => {
    const tag = registeredTag(state?.account, remembered)
    if (tag) engine.rememberRegistered(tag)
  })

  useEffect(() => {
    const { since } = signIn
    if (!autoTag || since === undefined || answeredTag.current === since) return
    answeredTag.current = since
    void engine.request("signInAction", { action: "confirmTag", tag: autoTag }).then((reply) => {
      // The page took no answer, so the person types the tag, as for any passkey.
      if (!reply.ok) setSignIn((current) => (current.since === since ? asking(since) : current))
    })
  })

  /** Logs out. An account whose @tag never registered goes with its data, so the phone forgets it. */
  const onSignOut = async () => {
    const lost = lostByLogOut(state?.account, remembered)
    setMayAskEarly(false)
    setKeptTurn("over")
    setMissed(undefined)
    setLosses(NO_LOSSES)
    pages.closeSheet()
    setSignIn(IDLE)
    setSignOut({ leaving: true, deleting: true })
    const out = afterSignOut(await engine.request("signOut", null))
    if (lost && out.leaving) engine.forgetRemembered(lost)
    // The menu closed once Log out was picked: the tab it left from says why it didn't finish.
    if (out.failure && state?.account) pages.backToTab()
    setSignOut(out)
    // The welcome comes back, then the way in draws on Accounts, whichever tab the account left.
    if (out.leaving) pages.showAccounts()
    return out
  }

  /** Logs in as the account used last, unless a key's add on another account holds the way in. */
  const onLogInLast = () => {
    if (!last || !heldByAdd(last.tag)) onLogIn(last)
  }

  /**
   * A remembered account, chosen on the welcome: Face ID for the one the phone kept, else its
   * passkey. A wallet that stopped twice opens by the passkey, as its tile says.
   */
  const onOpenAccount = (tag: string) => {
    const chosen = remembered.find((one) => one.tag === tag)
    if (!chosen || heldByAdd(tag)) return
    if (chosen === last && missed === "cancelled" && engine.keepsAccount()) void onReopen()
    else onLogIn(chosen)
  }

  /**
   * Removes a remembered account from the phone. The last account used may still have its data and
   * its Face ID copy on the phone, so the page's sign-out deletes them, as Log out does, and the
   * account goes once they did: a sign-out that failed leaves its row to remove again.
   */
  const onRemoveAccount = (tag: string) => {
    const chosen = remembered.find((one) => one.tag === tag)
    if (!chosen || signOut.deleting) return
    if (chosen !== last) return engine.forgetRemembered(chosen.credentialId)
    if (signIn.busy || keptTurn === "opening") return
    // The sign-out drops a sign-up, so only one the person may leave gives way to it.
    if (signUp && !closable(signUp)) return
    setSignUp(undefined)
    void onSignOut().then((out) =>
      out.leaving
        ? engine.forgetRemembered(chosen.credentialId)
        : setSignOut({ ...out, removing: tag }),
    )
  }

  const { removing } = signOut
  /** A Remove on the welcome whose sign-out the page couldn't take, which Try again asks again. */
  const unremoved =
    removing && signOut.failure
      ? { failure: signOut.failure, retry: () => onRemoveAccount(removing) }
      : undefined

  return {
    route,
    note,
    way,
    page,
    method,
    backupPlaces,
    remembered,
    last,
    choosing,
    signingUp: !!signUp?.busy,
    secondKey,
    signOut,
    unremoved,
    onSignIn,
    onLogIn,
    onLogInLast,
    onChoose,
    onStopChoosing: () => setChoosing(undefined),
    onReopen,
    onOpenAccount,
    onRemoveAccount,
    onCancelTag: () => {
      // The sheet goes once the page drops the sign-in, and the welcome asks for nothing.
      setSignIn(IDLE)
      void engine.request("signInAction", { action: "cancel" })
    },
    onSignUp,
    onSecondKey,
    onSecondKeyDone: () => setPickedKey(undefined),
    onElsewhere: () => setElsewhere(true),
    onBack: () => {
      setElsewhere(false)
      if (signUp && closable(signUp)) setSignUp(undefined)
    },
    onSignOut,
    /** Drops the notice of a log out that didn't finish. */
    dropLogOutFailure: () => setSignOut((now) => (now.failure ? SIGNED_IN : now)),
  }
}
