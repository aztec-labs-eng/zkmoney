import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useState, useSyncExternalStore } from "react"
import { StyleSheet, Text, View } from "react-native"
import { copy } from "./BootScreen.copy"
import type { EngineClient } from "./engineClient"
import { color, space, type } from "./theme"
import { Debug, Failure, RingSpinner } from "./ui"

/** The last boot failure, kept while the page tries again, so the screen does not flicker. */
function useLastFailure(state: EngineState | undefined): EngineFailure | undefined {
  const [last, setLast] = useState<EngineFailure>()
  const next = state?.wallet === "ready" ? undefined : state?.failure ?? last
  if (next !== last) setLast(next)
  return next
}

/** The web wallet's boot screen, while the wallet starts, with why it failed when it did. */
export function BootScreen({ engine, notHosted }: { engine: EngineClient; notHosted?: string }) {
  const state = useSyncExternalStore(engine.subscribe, engine.getState)
  const failure = useLastFailure(state)
  return (
    <View
      style={styles.screen}
      accessible={!failure && !notHosted}
      accessibilityLabel={copy.loading}
    >
      {!notHosted && (
        <>
          <RingSpinner />
          <Text style={styles.label}>{copy.loading}</Text>
        </>
      )}
      {notHosted ? (
        <View style={styles.problem}>
          <Text style={styles.failure}>{copy.notHosted}</Text>
          <Debug text={notHosted} />
        </View>
      ) : (
        failure && (
          <View style={styles.problem}>
            <Failure failure={failure} />
            <Text style={styles.label}>{copy.retrying}</Text>
          </View>
        )
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[16],
    paddingHorizontal: space[24],
    backgroundColor: color.canvas,
  },
  label: { ...type.body, color: color.textSecondary, textAlign: "center" },
  problem: { gap: space[8], alignItems: "center" },
  failure: { ...type.body, color: color.bad, textAlign: "center" },
})
