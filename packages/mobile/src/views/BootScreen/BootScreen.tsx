import { View } from "react-native"
import { space, Text, themedStyles } from "@obsidion/mobile-ds"
import { Debug } from "../FailureMessage/FailureMessage"
import { copy } from "./BootScreen.copy"

/**
 * What shows when the app can't run the wallet page: the page is missing, or speaks another bridge
 * protocol. The way in shows the wallet starting.
 */
export function BootScreen({ notHosted }: { notHosted: string }) {
  const styles = useStyles()
  return (
    <View style={styles.screen}>
      <Text tone="bad" align="center">
        {copy.notHosted}
      </Text>
      <Debug text={notHosted} />
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[8],
    paddingHorizontal: space[24],
    backgroundColor: color.canvas,
  },
}))
