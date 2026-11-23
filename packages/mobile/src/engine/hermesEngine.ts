// The wallet engine in the app's Hermes, on Aztec's native stack, in place of a hidden web view.
// The module relays the app's requests to it, and its messages to the module's handlers.
import "@aztec-foundation/react-native"
import "./hermesGlobals"
import { prfSalts, selectWebPasskeyRpId } from "@obsidion/passkey-web"
import WalletEngine from "../../modules/wallet-engine"
import { openEngine } from "../../../mobile-engine/src/app/open"
import { serve } from "../../../mobile-engine/src/app/serve"
import type { WebKitScope } from "../../../mobile-engine/src/platform/host"
import { nativeHost } from "../../../mobile-engine/src/platform/host"
import { signedRequests } from "../../../mobile-engine/src/protocol/signing"

const env = {
  VITE_NETWORK: process.env.EXPO_PUBLIC_NETWORK,
  VITE_CONFIG_PROFILE_URL: process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL,
  VITE_CONFIG_EXPECTED_PROFILE_ID: process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID,
  VITE_L1_RPC_URL: process.env.EXPO_PUBLIC_L1_RPC_URL,
  VITE_NODE_API_KEY: process.env.EXPO_PUBLIC_NODE_API_KEY,
  VITE_LINK_ORIGIN: process.env.EXPO_PUBLIC_LINK_ORIGIN,
}
const rpId = selectWebPasskeyRpId({
  VITE_PASSKEY_ENVIRONMENT: process.env.EXPO_PUBLIC_PASSKEY_ENVIRONMENT,
})

// The engine's handlers, as a web view's page reaches them.
const scope: WebKitScope = {
  webkit: { messageHandlers: { zkmEngine: { postMessage: (m) => WalletEngine.engineMessage(m as never) } } },
}

// ponytail: settings last until the app quits; AsyncStorage when they must survive it.
const prefs = new Map<string, string>()
const memoryStorage = {
  getItem: (key: string) => prefs.get(key) ?? null,
  setItem: (key: string, value: string) => void prefs.set(key, value),
} as Storage

let engine: ReturnType<typeof openEngine>
let stopServing = () => {}

function open() {
  stopServing()
  engine = openEngine({
    scope,
    env,
    build: "hermes",
    aztecMajor: "6",
    rpId,
    userAgent: "zk.money iOS",
    prefs: memoryStorage,
    reload: () =>
      setTimeout(() => {
        void WalletEngine.engineMessage({ kind: "replaced" })
        open()
      }),
  })
  stopServing = serve(engine, {}, nativeHost(scope)!)
}

export async function startHermesEngine() {
  const { prfFirstSalt, prfSecondSalt } = await prfSalts()
  WalletEngine.configure(
    JSON.stringify({ rpId, prfFirstSalt: [...prfFirstSalt], prfSecondSalt: [...prfSecondSalt] }),
    JSON.stringify(signedRequests),
  )
  WalletEngine.addListener("onEngineRequest", ({ id, method, params }) => {
    engine.request(method, params).then(
      (reply) => WalletEngine.engineReply(id, reply, null),
      (e: unknown) => WalletEngine.engineReply(id, null, e instanceof Error ? e.message : String(e)),
    )
  })
  WalletEngine.addListener("onEngineLifecycle", ({ event }) => engine.lifecycle(event as never))
  open()
}
