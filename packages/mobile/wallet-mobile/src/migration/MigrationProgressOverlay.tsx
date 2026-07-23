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
  const {
    phase,
    amount,
    operationCount,
    plannedOperations,
    residualCount,
    error,
    startMigration,
    retry,
    dismiss,
  } = useMigrationFlow()
  // `awaitingExecution` waits on a third party for an unbounded time, so it renders nothing:
  // this overlay is `absoluteFill` with a scrim, and disabling pointer events alone would still
  // cover the wallet on every launch for the whole wait. The exit keeps running in the
  // background and the flow completes on its own. Surfacing in-flight progress needs a
  // non-blocking element — a banner or an activity row — not this modal.
  //
  // The phase guard wins over `promptVisible`: while awaiting execution the v4 notes are still
  // unspent, so detection keeps reporting `has-migratable` and would otherwise re-raise the
  // full-screen prompt over the resting exit.
  const visible = phase === "awaitingExecution" ? false : phase !== "idle" || promptVisible

  return (
    <NativeMigrationPromptView
      style={[StyleSheet.absoluteFill, { zIndex: 200 }]}
      pointerEvents={visible ? "auto" : "none"}
      visible={visible}
      phase={phase}
      amount={amount || balance || ""}
      operationCount={operationCount}
      plannedOperations={plannedOperations}
      residualCount={residualCount}
      errorMessage={error}
      onStart={startMigration}
      onRetry={retry}
      onDismiss={dismiss}
    />
  )
}
