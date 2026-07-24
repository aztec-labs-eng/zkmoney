import React, { useCallback } from "react"
import { StyleSheet } from "react-native"

import { NativeMigrationStartSheetView } from "../../modules/native-ui"
import type { MigrationSurface } from "../migration/migrationSurface"
import { useMigrationFlow } from "../migration/useMigrationFlow"

export type StartSheetStep = "pitch" | "explainer" | "signing" | "retry"

/**
 * Which start-sheet step to show, as a pure function of the mount site's
 * `pitchVisible` state and the provider surface. The provider owns
 * explainer/signing (a parked start or in-flight address update); pitch and
 * retry are pre-start UI only the mount site knows about — retry when the
 * banner says the address update is still pending, pitch otherwise.
 */
export function startSheetStep(
  pitchVisible: boolean,
  surface: MigrationSurface,
): StartSheetStep | null {
  if (surface.sheet === "signing") return "signing"
  if (surface.sheet === "prompt") return "explainer"
  if (!pitchVisible) return null
  return surface.banner === "address-pending" ? "retry" : "pitch"
}

interface MigrationStartSheetNativeProps {
  /** The mount site (U6) owns pitch visibility — set on banner tap. */
  pitchVisible: boolean
  onClosePitch: () => void
}

/**
 * Host for the "Upgrade to a faster zk.money" start sheet. Layered at the z998
 * sheet band (the `AddFundsSheetNative` pattern); step state lives in the
 * migration provider plus the mount site's `pitchVisible`.
 */
export function MigrationStartSheetNative({
  pitchVisible,
  onClosePitch,
}: MigrationStartSheetNativeProps) {
  const { surface, startMigration, retry, dismiss } = useMigrationFlow()
  const step = startSheetStep(pitchVisible, surface)
  const visible = step != null

  const handleStart = useCallback(() => {
    // Parks the start behind the address-binding explainer — the sheet advances
    // to "explainer" via the provider surface, so the local pitch state retires.
    startMigration()
    onClosePitch()
  }, [startMigration, onClosePitch])

  const handleContinue = useCallback(() => {
    // Retire the local pitch state (no-op on the explainer path) — a successful retry clears the
    // surface, and a lingering pitchVisible would fall the sheet back to a stray pitch.
    onClosePitch()
    retry() // runs the address update (explainer "Continue" / retry "Try again")
  }, [retry, onClosePitch])

  const handleDismiss = useCallback(() => {
    dismiss()
    onClosePitch()
  }, [dismiss, onClosePitch])

  const handleLearnMore = useCallback(() => {
    // "Learn more" has no destination yet.
  }, [])

  return (
    <NativeMigrationStartSheetView
      style={[StyleSheet.absoluteFill, { zIndex: visible ? 998 : -1 }]}
      visible={visible}
      step={step ?? "pitch"}
      onStart={handleStart}
      onContinue={handleContinue}
      onLearnMore={handleLearnMore}
      onDismiss={handleDismiss}
      pointerEvents={visible ? "auto" : "none"}
    />
  )
}
