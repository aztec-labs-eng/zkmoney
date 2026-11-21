import type {
  ActivityItem,
  EngineAccount,
  PasskeyAssertion,
} from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { BackHandler } from "react-native"
import { counterpartyOf, type Person } from "../../logic/contacts/contacts"
import { PROTOCOL, type EngineClient } from "../../logic/engineClient/engineClient"
import { signInRoute } from "../../logic/passkey/passkey"
import { screenFor } from "../../logic/screen/screen"
import { afterSignIn, IDLE } from "../../logic/signIn/signIn"
import { afterSignOut, SIGNED_IN } from "../../logic/signOut/signOut"
import {
  back,
  backAction,
  stackOf,
  type Opener,
  type Tab,
  type Where,
} from "../../logic/stack/stack"
import { ActivityScreen, ROWS_PER_PAGE } from "../ActivityScreen/ActivityScreen"
import { BootScreen } from "../BootScreen/BootScreen"
import { ContactScreen } from "../ContactScreen/ContactScreen"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import { HomeScreen } from "../HomeScreen/HomeScreen"
import { PaySheet, type PayTo } from "../PaySheet/PaySheet"
import { RequestScreen } from "../RequestScreen/RequestScreen"
import { SendScreen } from "../SendScreen/SendScreen"
import { Shell } from "../Shell/Shell"
import { SignInScreen } from "../SignInScreen/SignInScreen"
import { TxDetailSheet } from "../TxDetailSheet/TxDetailSheet"

interface Props {
  engine: EngineClient
  /** A development build's recorded answer of a test passkey, for a build iOS cannot ask for. */
  testPasskey?: PasskeyAssertion
}

/** Starts the wallet page and shows the screen its state calls for. */
export function Root({ engine, testPasskey }: Props) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const [notHosted, setNotHosted] = useState<string>()
  const [signIn, setSignIn] = useState(IDLE)
  const [signOut, setSignOut] = useState(SIGNED_IN)
  const [tab, setTab] = useState<Tab>("wallet")
  /** The contact page open over the tab, if any. */
  const [person, setPerson] = useState<Person>()
  /** Where Contacts' back goes: the page it was opened from. */
  const [contactsFrom, setContactsFrom] = useState<Opener>("send")
  /** How many rows Activity shows: a page more each time it nears its end. */
  const [shown, setShown] = useState(ROWS_PER_PAGE)
  /** The pay sheet, with the account it opened on: it outlives a page that loses the account. */
  const [paying, setPaying] = useState<{ to: PayTo; account: EngineAccount }>()
  /** The activity item whose detail is open. */
  const [detail, setDetail] = useState<ActivityItem>()
  /** The shell's menu is open. */
  const [menu, setMenu] = useState(false)
  const screen = screenFor(state, signIn.busy)
  const hidden = !!state?.prefs?.hideBalances
  const route = signInRoute(engine.passkeyDomain, state?.network, testPasskey)

  useEffect(() => {
    engine.start().catch((e: unknown) => setNotHosted(String(e)))
  }, [engine])

  const onSignIn = async () => {
    if (!route) return
    setSignIn({ busy: true })
    setTab("wallet")
    setPerson(undefined)
    setDetail(undefined)
    setMenu(false)
    // The notice that the last sign-out left data behind stays until an account signs in.
    setSignOut(({ dataStayed }) => ({ ...SIGNED_IN, ...(dataStayed && { dataStayed }) }))
    const reply =
      route.kind === "recorded"
        ? await engine.request("signIn", route.answer)
        : await engine.signInWithPasskey()
    if (reply?.ok) setSignOut(SIGNED_IN)
    setSignIn(afterSignIn(reply))
  }

  const onSignOut = async () => {
    setSignIn(IDLE)
    setSignOut({ leaving: true })
    setSignOut(afterSignOut(await engine.request("signOut", null)))
  }

  const closePay = useCallback(() => setPaying(undefined), [])
  const closeDetail = useCallback(() => setDetail(undefined), [])
  const open = (next: Tab) => {
    setTab(next)
    setPerson(undefined)
    setShown(ROWS_PER_PAGE)
  }
  const openContacts = () => {
    if (tab !== "contacts") setContactsFrom(tab)
    open("contacts")
  }
  const where: Where = { tab, contactsFrom, person: !!person }
  /** Leaves the open page for the one under it. */
  const goBack = (to: Where) => (to.tab === tab ? setPerson(undefined) : open(to.tab))
  /** Android's back, and the swipe from the left edge on iOS where it leaves a page. */
  const action =
    screen.name === "home"
      ? backAction(where, { menu, sheet: !!(paying || detail), signingOut: !!signOut.leaving })
      : undefined
  useEffect(() => {
    if (!action) return
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (action.kind === "menu") setMenu(false)
      else goBack(action.to)
      return true
    })
    return () => handler.remove()
  })

  if (screen.name === "outdated") {
    const protocols = `page protocol ${String(screen.protocol)}, app protocol ${PROTOCOL}`
    return <BootScreen engine={engine} notHosted={protocols} />
  }

  // A sheet keeps the shell: a paylink's link is on the sheet alone, and must outlive a page that
  // iOS ended.
  const account = screen.name === "home" ? screen.account : paying?.account
  if (account) {
    const pay = (to: PayTo) => setPaying({ to, account })
    // The sheet follows its item as the page updates it.
    const opened = detail && (account.activity?.items.find(({ id }) => id === detail.id) ?? detail)
    // Its avatar opens whoever the funds moved with, unless their page is already open.
    const them = opened && counterpartyOf(opened)
    const theirPage =
      them && them.tag !== person?.tag
        ? {
            tag: them.tag,
            open: () => {
              setDetail(undefined)
              setPerson(them)
            },
          }
        : undefined
    return (
      <Shell
        engine={engine}
        account={account}
        pages={stackOf(where)}
        onTab={open}
        onEnd={
          tab === "activity" && !person ? () => setShown((rows) => rows + ROWS_PER_PAGE) : undefined
        }
        onOpen={setPerson}
        onContacts={openContacts}
        swipeBack={action?.kind === "page"}
        onSwipedBack={() => {
          const to = back(where)
          if (to) goBack(to)
        }}
        toEnd={!!person}
        signingOut={!!signOut.leaving}
        signOutFailure={signOut.failure}
        onSignOut={() => void onSignOut()}
        menu={menu}
        onMenu={setMenu}
        sheet={
          paying ? (
            <PaySheet
              engine={engine}
              to={paying.to}
              account={state?.account ?? paying.account}
              signedOut={!state?.account}
              hidden={hidden}
              onClose={closePay}
            />
          ) : (
            opened && <TxDetailSheet item={opened} onClose={closeDetail} contact={theirPage} />
          )
        }
      >
        {(page) =>
          page === "person" ? (
            person && (
              <ContactScreen
                key={person.tag}
                engine={engine}
                account={account}
                person={person}
                onBack={() => setPerson(undefined)}
                onRemoved={openContacts}
                onSend={(tag) => pay({ kind: "tag", tag })}
                onOpen={setDetail}
              />
            )
          ) : (
            <>
              {page === "wallet" && (
                <HomeScreen
                  account={account}
                  hidden={hidden}
                  onHide={(hide) => void engine.request("savePrefs", { hideBalances: hide })}
                  onReceive={() => open("request")}
                  onSend={() => open("send")}
                  onOpen={setDetail}
                  onViewAll={() => open("activity")}
                />
              )}
              {page === "activity" && (
                <ActivityScreen activity={account.activity} limit={shown} onOpen={setDetail} />
              )}
              {page === "send" && (
                <SendScreen
                  engine={engine}
                  account={account}
                  onBack={() => open("wallet")}
                  onPaylink={() => pay({ kind: "link" })}
                  onPick={(tag) => pay({ kind: "tag", tag })}
                  onAll={openContacts}
                />
              )}
              {page === "request" && (
                <RequestScreen engine={engine} account={account} onBack={() => open("wallet")} />
              )}
              {page === "contacts" && (
                <ContactsScreen
                  engine={engine}
                  account={account}
                  onBack={() => open(contactsFrom)}
                  onOpen={setPerson}
                />
              )}
            </>
          )
        }
      </Shell>
    )
  }
  if (screen.name === "engine") return <BootScreen engine={engine} notHosted={notHosted} />
  return (
    <SignInScreen
      route={route?.kind}
      busy={signIn.busy}
      failure={signIn.failure}
      dataStayed={signOut.dataStayed}
      onSignIn={() => void onSignIn()}
    />
  )
}
