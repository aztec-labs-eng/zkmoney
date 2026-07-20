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
  // The wait for a relayer is unbounded, so this phase must not hold a full-screen modal over
  // the wallet: the user would lose balance, send, and receive on every launch for its whole
  // duration. The other phases are seconds-long and stay blocking.
  const blocking = visible && phase !== "awaitingExecution"

  return (
    <NativeMigrationPromptView
      style={[StyleSheet.absoluteFill, { zIndex: 200 }]}
      pointerEvents={blocking ? "auto" : "none"}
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
