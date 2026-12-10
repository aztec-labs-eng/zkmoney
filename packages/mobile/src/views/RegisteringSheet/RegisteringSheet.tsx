import { StyleSheet, View } from "react-native"
import { GradientSpinner, NoteLine, Sheet, SheetHead, size, space } from "@obsidion/mobile-ds"
import { fill } from "../../logic/fill/fill"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./RegisteringSheet.copy"

/**
 * The wallet's hold while the account's @tag registers on money it already has, as the web's
 * activation holds Home. It follows a paylink's claim sheet, and nothing closes it: it goes once
 * the @tag is registered.
 */
export function RegisteringSheet({ tag }: { tag: string }) {
  const named = { tag }
  return (
    <Sheet>
      <SheetHead
        title={fill(copy.title, named)}
        subtitle={copy.subtitle}
        mark={<GradientSpinner size={size.optionMark} />}
      />
      <View style={styles.body}>
        <View>
          <ProgressStep state="done" title={copy.created} line={`@${tag}`} />
          <ProgressStep state="done" title={copy.funded} />
          <ProgressStep state="now" title={fill(copy.registering, named)} />
          <ProgressStep state="next" title={copy.ready} last />
        </View>
        <NoteLine center icon="info" label={fill(copy.held, named)} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
})
