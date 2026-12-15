import { Pressable, StyleSheet, Switch, View } from "react-native"
import { GroupLabel } from "./GroupLabel"
import { haptic } from "./haptics"
import { Icon } from "./Icon"
import { pressable } from "./pressable"
import { Text } from "./Text"
import { radius, size, space } from "./tokens"
import { themedStyles, usePalette } from "./theme"

/** A row of a `SettingsGroup`. */
export type SettingsRowProps =
  /** A label and its value, read-only, such as the network. */
  | { kind: "value"; label: string; value: string }
  /** One of the group's choices: a check marks the one picked, and a tap picks it. */
  | { kind: "choice"; label: string; checked: boolean; onPress(): void }
  /** A setting that is on or off, with a switch. `disabled` while the phone can't offer it. */
  | { kind: "switch"; label: string; on: boolean; onChange(on: boolean): void; disabled?: boolean }
  /** Opens something outside the app, such as a page in the browser. */
  | { kind: "link"; label: string; onPress(): void }

/**
 * Settings' rows on one tile, under the group's title if it has one. A group whose rows are choices
 * is one choice: VoiceOver reads its rows as radio buttons under the title.
 */
export function SettingsGroup({
  title,
  rows,
}: {
  title?: string
  rows: readonly SettingsRowProps[]
}) {
  const styles = useStyles()
  const choice = rows.every((row) => row.kind === "choice")
  return (
    <View style={styles.group}>
      {title && <GroupLabel>{title}</GroupLabel>}
      <View
        style={styles.tile}
        accessibilityRole={choice ? "radiogroup" : undefined}
        accessibilityLabel={choice ? title : undefined}
      >
        {rows.map((row, i) => (
          <View key={row.label}>
            {i > 0 && <View style={styles.rule} />}
            <SettingsRow {...row} />
          </View>
        ))}
      </View>
    </View>
  )
}

function SettingsRow(row: SettingsRowProps) {
  const styles = useStyles()
  const { color } = usePalette()
  switch (row.kind) {
    case "value":
      return (
        <View style={styles.row} accessible accessibilityLabel={`${row.label}, ${row.value}`}>
          <Text>{row.label}</Text>
          <Text tone="secondary" align="right" style={styles.value}>
            {row.value}
          </Text>
        </View>
      )
    case "choice":
      return (
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: row.checked }}
          onPress={row.onPress}
          style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
        >
          <Text style={styles.label}>{row.label}</Text>
          {row.checked && <Icon name="check" size={16} color={color.textPrimary} />}
        </Pressable>
      )
    case "switch":
      return (
        <View style={styles.row}>
          <Text style={styles.label} importantForAccessibility="no" accessibilityElementsHidden>
            {row.label}
          </Text>
          <SettingSwitch
            label={row.label}
            on={row.on}
            onChange={row.onChange}
            disabled={row.disabled}
          />
        </View>
      )
    case "link":
      return (
        <Pressable
          accessibilityRole="link"
          onPress={row.onPress}
          style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
        >
          <Text style={styles.label}>{row.label}</Text>
          <Icon name="arrow-up-right" size={16} color={color.textSecondary} />
        </Pressable>
      )
  }
}

/**
 * The switch at the end of a setting's row, which VoiceOver and TalkBack read by the setting's label.
 * The row hides its own label from them.
 */
export function SettingSwitch({
  label,
  on,
  onChange,
  disabled,
}: {
  label: string
  on: boolean
  onChange(on: boolean): void
  disabled?: boolean
}) {
  const styles = useStyles()
  const { color } = usePalette()
  return (
    <Switch
      style={styles.switch}
      accessibilityLabel={label}
      value={on}
      disabled={disabled}
      onValueChange={(next) => {
        // iOS's switch plays its own haptic, and Android's none.
        haptic(next ? "toggleOn" : "toggleOff")
        onChange(next)
      }}
      trackColor={{ false: color.control, true: color.action }}
      ios_backgroundColor={color.control}
      thumbColor={on ? color.white : color.textLead}
    />
  )
}

const useStyles = themedStyles(({ color }) => ({
  group: { gap: space[8] },
  tile: { borderRadius: radius[16], backgroundColor: color.tile },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[16],
    minHeight: size.row,
    paddingHorizontal: space[16],
    paddingVertical: space[12],
  },
  label: { flex: 1 },
  value: { flex: 1 },
  // React Native's iOS switch aligns itself to the top of a row taller than it.
  switch: { alignSelf: "center" },
  rule: {
    height: StyleSheet.hairlineWidth,
    marginLeft: space[16],
    backgroundColor: color.divider,
  },
}))
