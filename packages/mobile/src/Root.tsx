import type { PasskeyAssertion } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, useSyncExternalStore } from "react"
import type { EngineClient } from "./engineClient"
import { copy as engineCopy } from "./EngineScreen.copy"
import { EngineScreen } from "./EngineScreen"
import { HomeScreen } from "./HomeScreen"
import { signInRoute } from "./passkey"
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

  // Only a development build can reach the engine's status once the wallet is ready.
  const footer = __DEV__ && (
    <TextButton label={engineCopy.subtitle} onPress={() => setEngineOpen(true)} />
  )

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
    return (
      <HomeScreen
        account={screen.account}
        signingOut={signOut.leaving}
        failure={signOut.failure}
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
