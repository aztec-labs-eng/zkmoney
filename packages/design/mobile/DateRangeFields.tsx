import { View } from "react-native"
import { Text } from "./Text"
import { radius, space } from "./tokens"
import { themedStyles } from "./theme"

export interface DateRangeFieldsProps {
  fromLabel: string
  toLabel: string
  /** The start, already formatted; empty for none yet. */
  fromText: string
  /** The end, already formatted; empty for none yet. */
  toText: string
  /** The end the next pick sets, which takes the active rim. */
  active: "from" | "to"
}

/** Holds an empty box as tall as a filled one, so the sheet keeps its height as dates are picked. */
const NO_DATE = "\u00a0"

/** The From and To boxes over a `MonthCalendar`, side by side. */
export function DateRangeFields({
  fromLabel,
  toLabel,
  fromText,
  toText,
  active,
}: DateRangeFieldsProps) {
  const styles = useStyles()
  const box = (end: "from" | "to", label: string, text: string) => (
    <View accessible style={[styles.box, end === active && styles.active]}>
      <Text variant="fine" tone="secondary">
        {label}
      </Text>
      <Text variant="chip" numberOfLines={1}>
        {text || NO_DATE}
      </Text>
    </View>
  )
  return (
    <View style={styles.row}>
      {box("from", fromLabel, fromText)}
      {box("to", toLabel, toText)}
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  row: { flexDirection: "row", gap: space[8] },
  box: {
    flex: 1,
    gap: space[2],
    paddingVertical: space[8],
    paddingHorizontal: space[12],
    borderWidth: 1,
    borderColor: color.doneRim,
    borderRadius: radius[12],
    backgroundColor: color.tile,
  },
  active: { borderColor: color.fieldFocus },
}))
