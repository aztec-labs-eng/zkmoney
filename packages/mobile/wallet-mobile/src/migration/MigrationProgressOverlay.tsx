/**
 * MigrationProgressOverlay (U9/U10) — STAGED, UNVERIFIED (needs a device build).
 *
 * Per-tab native surface for the migration prompt + progress. Reads
 * `useMigrationFlow()` and drives the SwiftUI `NativeMigrationPromptView`. Shown
 * when a migration is in play (`phase !== "idle"`) OR when detection has found a
 * migratable balance (`promptVisible` — the pre-start prompt, which is not a flow
 * phase). The prompt/progress/done/error states are switched inside the SwiftUI
 * view off `phase`.
 */
import React from "react"
import { StyleSheet } from "react-native"
import { NativeMigrationPromptView } from "../../modules/native-ui"
import { useMigrationFlow } from "./useMigrationFlow"

export function MigrationProgressOverlay({
  balance,
  promptVisible = false,
}: {
  balance?: string
  promptVisible?: boolean
}) {
  const { phase, amount, error, startMigration, retry, dismiss } = useMigrationFlow()
  const visible = phase !== "idle" || promptVisible

  return (
    <NativeMigrationPromptView
      style={[StyleSheet.absoluteFill, { zIndex: 200 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      phase={phase}
      amount={amount || balance || ""}
      errorMessage={error}
      onStart={startMigration}
      onRetry={retry}
      onDismiss={dismiss}
    />
  )
}
