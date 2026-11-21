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
import { afterSignIn, asking, earlyAsk, IDLE } from "../../logic/signIn/signIn"
import { afterSignOut, SIGNED_IN } from "../../logic/signOut/signOut"
import { ActivityScreen, ROWS_PER_PAGE } from "../ActivityScreen/ActivityScreen"
import { BootScreen } from "../BootScreen/BootScreen"
import { ContactScreen } from "../ContactScreen/ContactScreen"
import { ContactsScreen } from "../ContactsScreen/ContactsScreen"
import { HomeScreen } from "../HomeScreen/HomeScreen"
import { PaySheet, type PayTo } from "../PaySheet/PaySheet"
import { RequestScreen } from "../RequestScreen/RequestScreen"
import { SendScreen } from "../SendScreen/SendScreen"
import { Shell, type Tab } from "../Shell/Shell"
import { TxDetailSheet } from "../TxDetailSheet/TxDetailSheet"
import { WayInScreen } from "../WayInScreen/WayInScreen"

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
  /** The @tag the running or last sign-in asked for: the remembered account's, none for any passkey. */
  const [signingInAs, setSigningInAs] = useState<string>()
  /** The launch's early ask is spent: made, overtaken by a tap, or not called for by the first state. */
  const [earlySpent, setEarlySpent] = useState(false)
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
  const screen = screenFor(state)
  const hidden = !!state?.prefs?.hideBalances
  const route = signInRoute(engine.passkeyDomain, state?.network, testPasskey)

  useEffect(() => {
    engine.start().catch((e: unknown) => setNotHosted(String(e)))
  }, [engine])

  /** With `credentialId`, the remembered account's passkey alone; without, any of the domain. */
  const onSignIn = async (credentialId?: string) => {
    if (!route) return
    setEarlySpent(true)
    setSignIn(asking(Date.now()))
    setSigningInAs(credentialId ? remembered?.tag : undefined)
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

  const onSignOut = async () => {
    setSignIn(IDLE)
    setSignOut({ leaving: true })
    setSignOut(afterSignOut(await engine.request("signOut", null)))
  }

  // A returning launch asks for the remembered account's passkey at once, while the wallet starts.
  // It decides once, on the page's first state, which names the network: no build signs in on mainnet.
  const early = earlyAsk({
    spent: earlySpent,
    remembered: !!remembered,
    prompt: route?.kind === "prompt",
    state,
  })
  useEffect(() => {
    if (earlySpent || !state) return
    setEarlySpent(true)
    if (early === "ask" && remembered) void onSignIn(remembered.credentialId)
  }, [early, earlySpent, state])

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

  if (screen.name === "outdated") {
    const protocols = `page protocol ${String(screen.protocol)}, app protocol ${PROTOCOL}`
    return <BootScreen notHosted={protocols} />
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
  if (notHosted) return <BootScreen notHosted={notHosted} />
  return (
    <WayInScreen
      state={state}
      signIn={signIn}
      remembered={remembered?.tag}
      early={early !== "no"}
      signingInAs={signingInAs}
      dataStayed={signOut.dataStayed}
      route={route?.kind}
      onSignIn={() => void onSignIn(remembered?.credentialId)}
      onAnyPasskey={() => void onSignIn()}
    />
  )
}
