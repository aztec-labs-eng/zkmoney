import type {
  ActivityItem,
  EngineAccount,
  PasskeyAssertion,
} from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { BackHandler } from "react-native"
import { counterpartyOf, type Person } from "../../logic/contacts/contacts"
import { PROTOCOL, type EngineClient } from "../../logic/engineClient/engineClient"
import { signInRoute } from "../../logic/passkey/passkey"
import { screenFor } from "../../logic/screen/screen"
import { afterSignIn, asking, IDLE } from "../../logic/signIn/signIn"
import { afterSignOut, SIGNED_IN } from "../../logic/signOut/signOut"
import { signUpUrl } from "../../logic/signUp/signUp"
import { earlyAsk, walletShows } from "../../logic/tilePage/tilePage"
import { ActivityScreen, ROWS_PER_PAGE } from "../ActivityScreen/ActivityScreen"
import { ContactScreen } from "../ContactScreen/ContactScreen"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import { HomeScreen } from "../HomeScreen/HomeScreen"
import { PaySheet, type PayTo } from "../PaySheet/PaySheet"
import { RequestScreen } from "../RequestScreen/RequestScreen"
import { SendScreen } from "../SendScreen/SendScreen"
import { Shell, type Tab } from "../Shell/Shell"
import { TileScreen } from "../TileScreen/TileScreen"
import { TxDetailSheet } from "../TxDetailSheet/TxDetailSheet"

interface Props {
  engine: EngineClient
  /** A development build's recorded answer of a test passkey, for a build iOS cannot ask for. */
  testPasskey?: PasskeyAssertion
}

/** Starts the wallet page and shows the screen its state calls for. */
export function Root({ engine, testPasskey }: Props) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const remembered = useSyncExternalStore(engine.subscribe, engine.getRemembered)
  const [notHosted, setNotHosted] = useState<string>()
  const [signIn, setSignIn] = useState(IDLE)
  const [signOut, setSignOut] = useState(SIGNED_IN)
  const [tab, setTab] = useState<Tab>("wallet")
  /** The contact page open over the tab, if any. */
  const [person, setPerson] = useState<Person>()
  /** Where Contacts' back goes: the page it was opened from. */
  const [contactsFrom, setContactsFrom] = useState<Tab>("send")
  /** Where a page that opens over Wallet goes back to: Wallet, or the page Contacts was opened from. */
  const back = tab === "contacts" ? contactsFrom : "wallet"
  /** How many rows Activity shows: a page more each time it nears its end. */
  const [shown, setShown] = useState(ROWS_PER_PAGE)
  /** The pay sheet, with the account it opened on: it outlives a page that loses the account. */
  const [paying, setPaying] = useState<{ to: PayTo; account: EngineAccount }>()
  /** The activity item whose detail is open. */
  const [detail, setDetail] = useState<ActivityItem>()
  /** The shell's menu is open. */
  const [menu, setMenu] = useState(false)
  /** The account Wallet last showed, by address: it stays from its first balance on. */
  const [walletFor, setWalletFor] = useState<string>()
  const screen = screenFor(state, signIn)
  const hidden = !!state?.prefs?.hideBalances
  const route = signInRoute(engine.passkeyDomain, state?.network, testPasskey)
  const signedIn = screen.name === "home" ? screen.account : undefined
  if (signedIn?.balance && walletFor !== signedIn.address) setWalletFor(signedIn.address)

  useEffect(() => {
    engine.start().catch((e: unknown) => setNotHosted(String(e)))
  }, [engine])

  /** With `credentialId`, the remembered account's passkey alone; without, any of the domain. */
  const onSignIn = async (credentialId?: string) => {
    if (!route || signIn.busy) return
    setSignIn(asking(Date.now()))
    setTab("wallet")
    setPerson(undefined)
    setDetail(undefined)
    setMenu(false)
    // The notice that the last sign-out left data behind stays until an account signs in.
    setSignOut(({ dataStayed }) => ({ ...SIGNED_IN, ...(dataStayed && { dataStayed }) }))
    const reply =
      route.kind === "recorded"
        ? await engine.request("signIn", route.answer)
        : await engine.signInWithPasskey(credentialId)
    if (reply?.ok) setSignOut(SIGNED_IN)
    setSignIn(afterSignIn(reply))
  }

  // A launch that remembers an account asks for its passkey while the wallet boots, once, as soon
  // as the page's first state shows the build can ask on its network. A sign-out never asks again.
  const launched = useRef(false)
  useEffect(() => {
    if (launched.current || !state) return
    launched.current = true
    const credentialId = earlyAsk(state, remembered, route?.kind)
    if (credentialId) void onSignIn(credentialId)
  })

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
  /** Android's back closes the menu, then someone's page, then a page opened over Wallet. */
  const pushed = !!person || tab === "request" || tab === "send" || tab === "contacts"
  useEffect(() => {
    if (screen.name !== "home" || signOut.leaving || !(menu || pushed) || paying || detail) return
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (menu) setMenu(false)
      else if (person) setPerson(undefined)
      else open(back)
      return true
    })
    return () => handler.remove()
  })

  // The tile holds a new account until its first balance is read. A sheet keeps the shell: a
  // paylink's link is on the sheet alone, and must outlive a page that iOS ended.
  const account =
    screen.name === "outdated"
      ? undefined
      : signedIn && walletShows(signedIn, walletFor)
        ? signedIn
        : paying?.account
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
        tab={tab}
        onTab={open}
        onEnd={
          tab === "activity" && !person ? () => setShown((rows) => rows + ROWS_PER_PAGE) : undefined
        }
        onOpen={setPerson}
        onContacts={openContacts}
        bare={tab !== "wallet" && tab !== "activity" && !person}
        toEnd={!!person}
        signingOut={!!signOut.leaving}
        signOutFailure={signOut.failure}
        onSignOut={() => void onSignOut()}
        remembered={remembered?.tag}
        onForget={() => {
          engine.forgetRemembered()
          setMenu(false)
        }}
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
        {(page, over) =>
          over && person ? (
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
                  onBack={() => open(back)}
                  onOpen={setPerson}
                />
              )}
            </>
          )
        }
      </Shell>
    )
  }
  const problem =
    screen.name === "outdated"
      ? `page protocol ${String(screen.protocol)}, app protocol ${PROTOCOL}`
      : notHosted
  return (
    <TileScreen
      state={state}
      signIn={signIn}
      remembered={remembered}
      route={route?.kind}
      problem={problem}
      dataStayed={signOut.dataStayed}
      signUp={signUpUrl(engine.passkeyDomain)}
      onSignIn={(credentialId) => void onSignIn(credentialId)}
      onForget={() => engine.forgetRemembered()}
    />
  )
}
