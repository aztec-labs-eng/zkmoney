import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect } from "react"
import { AccessibilityInfo, ScrollView, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Backdrop,
  BrandTile,
  Button,
  size,
  space,
  Text,
  TextButton,
  themedStyles,
  type TileBadge,
} from "@obsidion/mobile-ds"
import type { Blocked } from "../../logic/blocked/blocked"
import { DEMO_ENTRY } from "../../logic/demo/demoEntry"
import { sentences } from "../../logic/fill/fill"
import type { Reports } from "../../logic/report/report"
import { DemoHold } from "../DemoHold/DemoHold"
import { Debug } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./BlockedScreen.copy"

/** What blocks the app: the page's trouble, a screen that crashed, or an update the app needs. */
export type BlockedKind = Blocked["kind"] | "crashed" | "update"

/** The badge on the brand tile, by what blocks the app. */
const BADGES: Readonly<Record<BlockedKind, TileBadge>> = {
  notStarted: { tone: "warn", icon: "hourglass-line" },
  noPage: { tone: "warn", icon: "hourglass-line" },
  offline: { tone: "warn", icon: "wifi-slash" },
  webView: { tone: "bad", icon: "arrow-circle-up" },
  build: { tone: "bad", icon: "alert-circle" },
  crashed: { tone: "bad", icon: "alert-circle" },
  update: { tone: "pending", icon: "arrow-circle-up" },
}

/** The brand tile only decorates: the title says what happened. */
const DECORATIVE = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants" as const,
}

/**
 * The whole app while something blocks it, laid out as the welcome is: the brand tile with a badge
 * for the cause, what happened, one button, and Report under it for a fault the person can report.
 * `kind` picks the words, the badge and the button's label. Screen readers hear what happened as it
 * comes, and a hold on the title opens the demo, as on the welcome.
 */
export function BlockedScreen({
  kind,
  onPress,
  busy,
  report,
  detail,
  onDemo,
}: {
  kind: BlockedKind
  /** Try again, or the step the screen's label names. No button without it. */
  onPress?(): void
  /** A try runs behind the screen, so the button spins. */
  busy?: boolean
  /** The fault Report sends, and the reports that send it. */
  report?: { failure: EngineFailure; reports: Reports }
  /** Why, in a development build's words under the screen's own. */
  detail?: string
  onDemo?(): void
}) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const words = copy[kind]
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(words.title, words.body))
  }, [words])
  return (
    <View style={styles.screen}>
      <Backdrop />
      <ScrollView
        bounces={false}
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top }]}
      >
        <View style={styles.hero}>
          <View {...DECORATIVE}>
            <BrandTile size={size.launchTile} badge={BADGES[kind]} />
          </View>
          <View style={styles.words}>
            <DemoHold onDemo={onDemo}>
              <Text variant="landing" align="center" accessibilityRole="header">
                {words.title}
              </Text>
            </DemoHold>
            <Text variant="lead" tone="lead" align="center" style={styles.lead}>
              {words.body}
            </Text>
            {detail && <Debug text={detail} />}
          </View>
        </View>
        {onPress && (
          <View style={styles.actions}>
            <Button
              title={"cta" in words ? words.cta : copy.tryAgain}
              busy={busy}
              onPress={onPress}
            />
          </View>
        )}
        <View
          style={[styles.below, { paddingBottom: Math.max(insets.bottom + space[8], space[16]) }]}
        >
          {report && (
            <ReportAction
              failure={report.failure}
              title={sentences(words.title, words.body)}
              reports={report.reports}
            />
          )}
          {onDemo && DEMO_ENTRY.kind === "link" && (
            <TextButton label={copy.demo} onPress={onDemo} />
          )}
        </View>
      </ScrollView>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas },
  scroll: { flexGrow: 1 },
  hero: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[32],
    paddingHorizontal: space[32],
    paddingVertical: space[24],
  },
  words: { alignItems: "center", gap: space[12] },
  lead: { maxWidth: size.readable },
  actions: { paddingHorizontal: space[16] },
  below: {
    minHeight: size.welcomeFoot,
    alignItems: "center",
    gap: space[12],
    paddingTop: space[16],
    paddingHorizontal: space[16],
  },
}))
