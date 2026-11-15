import type { EngineAccount, PasskeyAssertion } from "@obsidion/mobile-engine/protocol"
import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import type { EngineClient } from "./engineClient"
import { copy as engineCopy } from "./EngineScreen.copy"
import { EngineScreen } from "./EngineScreen"
import { HomeScreen } from "./HomeScreen"
import { signInRoute } from "./passkey"
import type { PayMode } from "./pay"
import { PayScreen } from "./PayScreen"
import { screenFor } from "./screen"
import { afterSignIn, IDLE } from "./signIn"
import { SignInScreen } from "./SignInScreen"
import { afterSignOut, SIGNED_IN } from "./signOut"
import { TextButton } from "./ui"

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
  const [engineOpen, setEngineOpen] = useState(false)
  /** The pay screen, with the account it opened on: it outlives a page that loses the account. */
  const [paying, setPaying] = useState<{ mode: PayMode; account: EngineAccount }>()
  const screen = screenFor(state, signIn.busy)
  const route = signInRoute(engine.passkeyDomain, state?.network, testPasskey)

  useEffect(() => {
    engine.start().catch((e: unknown) => setNotHosted(String(e)))
  }, [engine])

  const onSignIn = async () => {
    if (!route) return
    setSignIn({ busy: true })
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

  // Only a development build can reach the engine's status once the wallet is ready.
  const footer = __DEV__ && (
    <TextButton label={engineCopy.subtitle} onPress={() => setEngineOpen(true)} />
  )

  // Ahead of every other screen: a paylink's link is on the pay screen alone, and must outlive a
  // page that iOS ended.
  if (paying) {
    return (
      <PayScreen
        engine={engine}
        mode={paying.mode}
        account={state?.account ?? paying.account}
        signedOut={!state?.account}
        onClose={closePay}
      />
    )
  }
  if (engineOpen || screen.name === "engine") {
    return (
      <EngineScreen
        engine={engine}
        notHosted={notHosted}
        onClose={engineOpen ? () => setEngineOpen(false) : undefined}
      />
    )
  }
  if (screen.name === "home") {
    const { account } = screen
    return (
      <HomeScreen
        account={screen.account}
        signingOut={signOut.leaving}
        failure={signOut.failure}
        onSend={() => setPaying({ mode: "send", account })}
        onRequest={() => setPaying({ mode: "request", account })}
        onSignOut={() => void onSignOut()}
        footer={footer}
      />
    )
  }
  return (
    <SignInScreen
      route={route?.kind}
      busy={signIn.busy}
      failure={signIn.failure}
      dataStayed={signOut.dataStayed}
      onSignIn={() => void onSignIn()}
      footer={footer}
    />
  )
}
