// Draws before the Aztec stack loads, then loads it and the wallet a step at a time, so a hang
// or a throw at load shows on screen.
import { useEffect, useState, type ComponentType } from "react"
import { ScrollView, Text } from "react-native"

const STEPS: [string, () => unknown][] = [
  ["@aztec-foundation/react-native", () => require("@aztec-foundation/react-native")],
  ...((process.env.EXPO_PUBLIC_RN_SMOKE === "true"
    ? [["smoke screen and @aztec-labs stack", () => require("../smoke/TokenSmoke").default]]
    : [
        ["wallet engine", () => require("../engine/hermesEngine").startHermesEngine()],
        ["app", () => require("../../App").default],
      ]) as [string, () => unknown][]),
]

// A fatal JS error shows on screen instead of aborting the app.
let report: (line: string) => void = () => {}
const describe = (e: unknown) => (e instanceof Error ? (e.stack ?? e.message) : String(e))
type ErrorUtils = { setGlobalHandler(handler: (e: unknown, fatal?: boolean) => void): void }
;(globalThis as { ErrorUtils?: ErrorUtils }).ErrorUtils?.setGlobalHandler((e, fatal) =>
  report(`${fatal ? "FATAL" : "ERROR"} ${describe(e)}`),
)

export default function SmokeBoot() {
  const [lines, setLines] = useState<string[]>([])
  const [Screen, setScreen] = useState<ComponentType>()

  useEffect(() => {
    const say = (line: string) => {
      console.log(`[smoke] ${line}`)
      setLines((all) => [...all, line])
    }
    report = (line) => {
      say(line)
      setScreen(undefined)
    }
    // Each step after a frame, so the line before it shows even if the step hangs.
    const run = (i: number, last: unknown) => {
      if (i === STEPS.length) return setScreen(() => last as ComponentType)
      const [name, load] = STEPS[i]
      say(`loading ${name}…`)
      setTimeout(() => {
        const start = Date.now()
        new Promise((done) => done(load())).then(
          (loaded) => {
            say(`loaded ${name} in ${((Date.now() - start) / 1000).toFixed(1)}s`)
            run(i + 1, loaded)
          },
          (e: unknown) => say(`FAIL ${name}: ${describe(e)}`),
        )
      }, 300)
    }
    run(0, undefined)
  }, [])

  if (Screen) return <Screen />
  return (
    <ScrollView style={{ flex: 1, backgroundColor: "#fff" }} contentContainerStyle={{ padding: 16, paddingTop: 70 }}>
      <Text style={{ fontSize: 18, fontWeight: "600" }}>Starting</Text>
      {lines.map((line, i) => (
        <Text key={i} selectable style={{ fontFamily: "Menlo", fontSize: 11, marginTop: 4 }}>
          {line}
        </Text>
      ))}
    </ScrollView>
  )
}
