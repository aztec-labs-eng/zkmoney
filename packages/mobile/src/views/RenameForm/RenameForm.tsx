import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { StyleSheet, View } from "react-native"
import { Button, Field, space, Text } from "@obsidion/mobile-ds"
import type { Reports } from "../../logic/report/report"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./RenameForm.copy"

interface Props {
  title: string
  placeholder: string
  /** What a blank name shows instead. */
  hint: string
  value: string
  onChange(value: string): void
  saving: boolean
  /** Words under the field, or the page's failure. */
  problem?: string | EngineFailure
  reports: Reports
  onSave(): void
  onCancel(): void
}

/** A contact or wallet page's form for the name the user gives it. */
export function RenameForm({
  title,
  placeholder,
  hint,
  value,
  onChange,
  saving,
  problem,
  reports,
  onSave,
  onCancel,
}: Props) {
  return (
    <View style={styles.form}>
      <Text variant="bodyBold">{title}</Text>
      <Field
        label={copy.name}
        placeholder={placeholder}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSave}
        autoFocus
        error={typeof problem === "string" ? problem : undefined}
      />
      <Text variant="caption" tone="secondary">
        {hint}
      </Text>
      {problem && typeof problem !== "string" && (
        <FailureMessage failure={problem} reports={reports} />
      )}
      <View style={styles.buttons}>
        <View style={styles.button}>
          <Button
            buttonStyle="secondary"
            title={copy.cancel}
            isDisabled={saving}
            onPress={onCancel}
          />
        </View>
        <View style={styles.button}>
          <Button title={saving ? copy.saving : copy.save} isDisabled={saving} onPress={onSave} />
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: space[12] },
  buttons: { flexDirection: "row", gap: space[12] },
  button: { flex: 1 },
})
