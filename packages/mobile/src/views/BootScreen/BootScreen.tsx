import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useState, useSyncExternalStore } from "react"
import { View } from "react-native"
import { RingSpinner, space, Text, themedStyles } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./BootScreen.copy"

/** The last boot failure, kept while the page tries again, so the screen does not flicker. */
function useLastFailure(state: EngineState | undefined): EngineFailure | undefined {
  const [last, setLast] = useState<EngineFailure>()
  const next = state?.wallet === "ready" ? undefined : state?.failure ?? last
  if (next !== last) setLast(next)
  return next
}

/** The web wallet's boot screen, while the wallet starts, with why it failed when it did. */
export function BootScreen({ engine, notHosted }: { engine: EngineClient; notHosted?: string }) {
  const styles = useStyles()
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
          <Text tone="secondary" align="center">
            {copy.loading}
          </Text>
        </>
      )}
      {notHosted ? (
        <View style={styles.problem}>
          <Text tone="bad" align="center">
            {copy.notHosted}
          </Text>
          <Debug text={notHosted} />
        </View>
      ) : (
        failure && (
          <View style={styles.problem}>
            <FailureMessage failure={failure} />
            <Text tone="secondary" align="center">
              {copy.retrying}
            </Text>
          </View>
        )
      )}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[16],
    paddingHorizontal: space[24],
    backgroundColor: color.canvas,
  },
  problem: { gap: space[8], alignItems: "center" },
}))
