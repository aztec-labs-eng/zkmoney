import { StyleSheet, View } from "react-native"
import { Card, GradientSpinner, NoteLine, size, space, Text } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./RegisteringScreen.copy"

/**
 * The steps while the account's @tag registers on money it already has, as the web's activation
 * takes Home's place: on Wallet instead of the balance and its buttons, above the newest activity,
 * and on Accounts and Savings instead of their pages. Every way to pay or receive comes back here.
 */
export function RegisteringScreen({ tag }: { tag: string }) {
  const named = { tag }
  return (
    <View style={styles.page}>
      <View style={styles.head}>
        <GradientSpinner size={size.emptyMark} />
        <Text variant="heading" align="center" accessibilityRole="header">
          {fill(copy.title, named)}
        </Text>
        <Text variant="body" tone="secondary" align="center">
          {copy.subtitle}
        </Text>
      </View>
      <Card padding={space[16]}>
        <ProgressStep state="done" title={copy.created} line={`@${tag}`} />
        <ProgressStep state="done" title={copy.funded} />
        <ProgressStep state="now" title={fill(copy.registering, named)} />
        <ProgressStep state="next" title={copy.ready} last />
      </Card>
      <NoteLine icon="info" label={fill(copy.held, named)} />
    </View>
  )
}

const styles = StyleSheet.create({
  page: { gap: space[16], paddingVertical: space[24] },
  head: { alignItems: "center", gap: space[12] },
})
