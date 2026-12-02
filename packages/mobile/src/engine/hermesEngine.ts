// The wallet engine in the app's Hermes, on Aztec's native stack, in place of a hidden web view.
// The module relays the app's requests to it, and its messages to the module's handlers.
import "@aztec-foundation/react-native"
import "./hermesGlobals"
import { prfSalts, selectWebPasskeyRpId } from "@obsidion/passkey-web"
import { Platform } from "react-native"
import WalletEngine from "../../modules/wallet-engine"
import type { Engine } from "../../../mobile-engine/src/app/engine"
import { openEngine } from "../../../mobile-engine/src/app/open"
import { watch } from "../../../mobile-engine/src/app/serve"
import { nativeHost, type AppChannel } from "../../../mobile-engine/src/platform/host"
import { signedRequests } from "../../../mobile-engine/src/protocol/signing"

const env = {
  VITE_NETWORK: process.env.EXPO_PUBLIC_NETWORK,
  VITE_CONFIG_PROFILE_URL: process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL,
  VITE_CONFIG_EXPECTED_PROFILE_ID: process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID,
  VITE_L1_RPC_URL: process.env.EXPO_PUBLIC_L1_RPC_URL,
  VITE_NODE_API_KEY: process.env.EXPO_PUBLIC_NODE_API_KEY,
  VITE_LINK_ORIGIN: process.env.EXPO_PUBLIC_LINK_ORIGIN,
  VITE_PREDICATE_VERIFICATION_HASH: process.env.EXPO_PUBLIC_PREDICATE_VERIFICATION_HASH,
  VITE_PREDICATE_CHAIN: process.env.EXPO_PUBLIC_PREDICATE_CHAIN,
  VITE_PREDICATE_API_KEY: process.env.EXPO_PUBLIC_PREDICATE_API_KEY,
  VITE_PREDICATE_BASE_URL: process.env.EXPO_PUBLIC_PREDICATE_BASE_URL,
  VITE_ZKMONEY_API_URL: process.env.EXPO_PUBLIC_ZKMONEY_API_URL,
  VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL:
    process.env.EXPO_PUBLIC_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL,
  VITE_REGISTRATION_ASK_DEPOSIT_TOTAL: process.env.EXPO_PUBLIC_REGISTRATION_ASK_DEPOSIT_TOTAL,
}
const rpId = selectWebPasskeyRpId({
  VITE_PASSKEY_ENVIRONMENT: process.env.EXPO_PUBLIC_PASSKEY_ENVIRONMENT,
})

const app: AppChannel = (message) => WalletEngine.engineMessage(message)

// ponytail: settings last until the app quits; AsyncStorage when they must survive it.
const prefs = new Map<string, string>()
const memoryStorage = {
  getItem: (key: string) => prefs.get(key) ?? null,
  setItem: (key: string, value: string) => void prefs.set(key, value),
} as Storage

let engine: Promise<Engine>
let stopServing = () => {}

function open() {
  stopServing()
  engine = openEngine({
    app,
    env,
    build: "hermes",
    rpId,
    userAgent: Platform.OS === "ios" ? "zk.money iOS" : "zk.money Android",
    // Hermes's stack frames name the bundle, under no origin: a report keeps none of them.
    origin: "hermes",
    prefs: memoryStorage,
    reload: () =>
      setTimeout(() => {
        void WalletEngine.engineMessage({ kind: "replaced" })
        open()
      }),
  })
  void engine.then((opened) => {
    stopServing = watch(opened, nativeHost(app))
  })
}

export async function startHermesEngine() {
  const { prfFirstSalt, prfSecondSalt } = await prfSalts()
  WalletEngine.configure(
    JSON.stringify({ rpId, prfFirstSalt: [...prfFirstSalt], prfSecondSalt: [...prfSecondSalt] }),
    JSON.stringify(signedRequests),
  )
  WalletEngine.addListener("onEngineRequest", ({ id, method, params }) => {
    engine
      .then((opened) => opened.request(method, params))
      .then(
        (reply) => WalletEngine.engineReply(id, reply, null),
        (e: unknown) =>
          WalletEngine.engineReply(id, null, e instanceof Error ? e.message : String(e)),
      )
  })
  WalletEngine.addListener("onEngineLifecycle", ({ event }) => {
    void engine.then((opened) => opened.lifecycle(event as never))
  })
  open()
}
