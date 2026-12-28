import { Pressable, StyleSheet, Switch, View } from "react-native"
import { Disc } from "./Disc"
import { GroupLabel } from "./GroupLabel"
import { haptic } from "./haptics"
import { Icon, type IconName } from "./Icon"
import { pressable } from "./pressable"
import { StatusBadge, type StatusBadgeProps } from "./StatusBadge"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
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
   * Opens a page of Settings, such as Account protection, with its mark and its value before the
   * chevron. `ink` colors the value, as a protection level's color.
   */
  | {
      kind: "page"
      label: string
      icon?: IconName
      value?: string
      ink?: "good" | "awaiting" | "bad"
      onPress(): void
    }
  /**
   * One of the things a page lists, read-only: its mark, then a line under its label, such as one
   * of the account's keys and where it works. `dimmed` while it doesn't work here. `badges` mark
   * it beside its label, such as the key that logged in.
   */
  | {
      kind: "item"
      label: string
      icon: IconName
      detail?: string
      dimmed?: boolean
      badges?: readonly StatusBadgeProps[]
    }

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
    case "page":
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={row.value ? `${row.label}, ${row.value}` : row.label}
          onPress={row.onPress}
          style={({ pressed }) => [styles.row, pressed && pressable.pressed]}
        >
          {row.icon && (
            <Disc icon={row.icon} shape="tile" tone="control" size={size.settingsMark} />
          )}
          <Text style={styles.label}>{row.label}</Text>
          {row.value && (
            <Text tone="secondary" style={row.ink && { color: color[row.ink] }}>
              {row.value}
            </Text>
          )}
          <Icon name="chevron-right" size={16} color={color.textSecondary} />
        </Pressable>
      )
    case "item":
      return (
        <View
          style={[styles.row, row.dimmed && styles.dimmed]}
          accessible
          accessibilityLabel={[row.label, ...(row.badges ?? []).map((b) => b.label), row.detail]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ disabled: !!row.dimmed }}
        >
          <Disc icon={row.icon} shape="tile" tone="control" size={size.optionMark} />
          <View style={styles.item}>
            <View style={styles.name}>
              <Text variant="label">{row.label}</Text>
              {row.badges?.map((badge) => (
                <StatusBadge key={badge.label} {...badge} />
              ))}
            </View>
            {row.detail && (
              <Text variant="caption" tone="secondary">
                {row.detail}
              </Text>
            )}
          </View>
        </View>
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
  item: { flex: 1, gap: space[4] },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space[8] },
  dimmed: { opacity: opacity.off },
  // React Native's iOS switch aligns itself to the top of a row taller than it.
  switch: { alignSelf: "center" },
  rule: {
    height: StyleSheet.hairlineWidth,
    marginLeft: space[16],
    backgroundColor: color.divider,
  },
}))
