import { requireNativeModule } from "expo"
import { useRef, useState, useSyncExternalStore } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { VerificationMethod, ZKPassport, type RequestOptions } from "@zkpassport/react-native"
import WalletEngine from "../../../modules/wallet-engine"
import type { EngineClient } from "../../logic/engineClient/engineClient"

/**
 * MOB-283 spike, never merged: runs ZKPassport's SDK inside the staging app. "Test passport" proves
 * the SDK's made-up passport, "Scan" opens the SDK's own screens, and "Our prover" proves saved
 * payment steps with the app's native prover, so both provers run in one session.
 */
const AZTEC_TESTNET = 679261766
const DOMAIN = process.env.EXPO_PUBLIC_SPIKE_DOMAIN ?? "wallet.zkpass.plyg.zk.money"
const SCOPE = process.env.EXPO_PUBLIC_SPIKE_SCOPE ?? "spike"
/** The account a proof is bound to, in place of the signed-in one: a script's, which then uses it. */
const ACCOUNT = process.env.EXPO_PUBLIC_SPIKE_ACCOUNT
/** Where a proof goes, a listener on the Mac that runs the simulator. */
const SINK = process.env.EXPO_PUBLIC_SPIKE_SINK

type TestRequest = { proveTestPassport?(): Promise<string> }
type TestEvents = {
  addListener(
    name: "onTestProgress",
    heard: (event: { message: string }) => void,
  ): {
    remove(): void
  }
}
const native = requireNativeModule<TestEvents>("ZKPassport")

const requestFor = (mode: "fast" | "compressed", account?: string): RequestOptions => ({
  query: { nationality: { excluded: ["PRK"] }, sanctions: true },
  service: {
    scope: SCOPE,
    devMode: true,
    uniqueIdentifierType: "none",
    allowedVerificationMethods: [VerificationMethod.ICAO_CHIP],
  },
  bind: { account: ACCOUNT ?? account, chainId: AZTEC_TESTNET },
  purpose: "Raise your deposit limit",
  mode,
})

export function SpikeCheck({ engine }: { engine: EngineClient }) {
  const address = useSyncExternalStore(engine.subscribe, engine.getState)?.account?.address
  const [open, setOpen] = useState(false)
  const [lines, setLines] = useState<string[]>([])
  const running = useRef(false)
  const say = (line: string) => {
    console.log(`[spike] ${line}`)
    setLines((held) => [...held.slice(-11), line])
  }
  async function run(name: string, work: () => Promise<string | void>) {
    if (running.current) return
    running.current = true
    const started = Date.now()
    const seconds = () => ((Date.now() - started) / 1000).toFixed(1)
    const heard = native.addListener("onTestProgress", ({ message }) =>
      say(`${seconds()}s ${message}`),
    )
    say(`${name} started`)
    try {
      const result = await work()
      say(`${name} done in ${seconds()}s${result ? `, ${result.length} characters` : ""}`)
      if (result && SINK)
        await fetch(`${SINK}/${encodeURIComponent(name)}`, { method: "POST", body: result })
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string }
      say(`${name} failed after ${seconds()}s: ${code ?? ""} ${message ?? String(error)}`)
    } finally {
      heard.remove()
      running.current = false
    }
  }
  async function testPassport(mode: "fast" | "compressed") {
    const request = await new ZKPassport(DOMAIN).createRequest(requestFor(mode, address))
    const { nativeRequest } = request as unknown as { nativeRequest: TestRequest }
    if (!nativeRequest.proveTestPassport) throw new Error("This build has no test passport.")
    return nativeRequest.proveTestPassport()
  }
  async function scan() {
    const request = await new ZKPassport(DOMAIN).createRequest(requestFor("fast", address))
    return JSON.stringify(await request.start())
  }
  async function ourProver() {
    const seconds = await WalletEngine.spikeProve?.("steps.msgpack")
    say(`our prover took ${seconds?.toFixed(1)}s`)
  }
  const actions: [string, () => Promise<string | void>][] = [
    ["Test passport", () => testPassport("fast")],
    ["Test passport, compressed", () => testPassport("compressed")],
    ["Scan", scan],
    ["Our prover", ourProver],
  ]
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {open && (
        <View style={styles.panel}>
          <Text style={styles.title}>ZKPassport spike</Text>
          <Text style={styles.line}>
            {address ? `Account ${address.slice(0, 10)}…` : "No account"}
          </Text>
          {actions.map(([name, work]) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              style={styles.action}
              onPress={() => void run(name, work)}
            >
              <Text style={styles.actionText}>{name}</Text>
            </Pressable>
          ))}
          {lines.map((line, index) => (
            <Text key={index} style={styles.line}>
              {line}
            </Text>
          ))}
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="ZKPassport spike"
        style={styles.toggle}
        onPress={() => setOpen(!open)}
      >
        <Text style={styles.actionText}>{open ? "Close" : "ZKP"}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  panel: {
    position: "absolute",
    left: 12,
    right: 12,
    top: 110,
    padding: 16,
    gap: 8,
    borderRadius: 16,
    backgroundColor: "#111c",
  },
  title: { color: "white", fontSize: 18, fontWeight: "600" },
  line: { color: "white", fontSize: 12 },
  action: { padding: 12, borderRadius: 10, backgroundColor: "#3a5bd9" },
  actionText: { color: "white", fontWeight: "600" },
  toggle: {
    position: "absolute",
    right: 12,
    top: 64,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 16,
    backgroundColor: "#3a5bd9",
  },
})
