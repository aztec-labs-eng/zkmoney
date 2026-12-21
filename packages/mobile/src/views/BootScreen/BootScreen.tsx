import { View } from "react-native"
import { space, Text, themedStyles } from "@obsidion/mobile-ds"
import { Debug } from "../FailureMessage/FailureMessage"
import { copy } from "./BootScreen.copy"

/** Why the app can't run the wallet page: a build without it, or a page of another protocol. */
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
