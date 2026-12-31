import type { ReactNode } from "react"
import { StyleSheet } from "react-native"
import { ScreenStack, ScreenStackItem } from "react-native-screens"
import { themedStyles } from "./theme"

export interface StackPage {
  /** Names the page in its stack: a page that keeps its key keeps its place and its state. */
  key: string
  page: ReactNode
}

const HEADER = { hidden: true }

/**
 * A tab's pages, the platform's own navigation stack: a page opened over another slides in over it.
 * On iOS a swipe from the left edge takes the open page back, as UINavigationController's does.
 */
export function PageStack({
  pages,
  swipeBack,
  onSwipedBack,
}: {
  /** The pages, the tab's own first and the open page last. */
  pages: readonly StackPage[]
  /** The swipe can take the open page back. Off where back must wait, as while a sheet is open. */
  swipeBack: boolean
  /** iOS took the open page away at the end of a swipe, so the app drops it as well. */
  onSwipedBack(): void
}) {
  const styles = useStyles()
  return (
    <ScreenStack style={styles.stack} nativeContainerStyle={styles.page}>
      {pages.map(({ key, page }, i) => (
        <ScreenStackItem
          key={key}
          screenId={key}
          activityState={2}
          style={StyleSheet.absoluteFill}
          contentStyle={styles.page}
          headerConfig={HEADER}
          gestureEnabled={swipeBack && i === pages.length - 1}
          onDismissed={onSwipedBack}
        >
          {page}
        </ScreenStackItem>
      ))}
    </ScreenStack>
  )
}

const useStyles = themedStyles(({ color }) => ({
  stack: { flex: 1 },
  page: { flex: 1, backgroundColor: color.canvas },
}))
