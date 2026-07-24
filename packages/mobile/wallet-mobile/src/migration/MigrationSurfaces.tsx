/**
 * MigrationSurfaces — the non-blocking migration UI set, mounted app-wide as siblings AFTER the
 * app tree: top progress toast, bottom terminal cards (done/failed), and the upgrade start sheet.
 * Which surface shows is decided by `deriveMigrationSurface` (provider-owned); this file only
 * hosts the native views. Also provides `useUpgradeSheet` so the Home banner can open the pitch.
 */
import React, { createContext, useCallback, useContext, useMemo, useState } from "react"
import { NativeMigrationTerminalCardsView, NativeMigrationToastView } from "../../modules/native-ui"
import { MigrationStartSheetNative } from "../components/MigrationStartSheetNative"
import { useMigrationFlow } from "./useMigrationFlow"

const MigrationSheetContext = createContext<{ openSheet: () => void } | null>(null)

/** Open the upgrade start sheet (banner tap). Throws outside `MigrationSurfaces`. */
export function useUpgradeSheet(): { openSheet: () => void } {
  const ctx = useContext(MigrationSheetContext)
  if (!ctx) throw new Error("useUpgradeSheet must be used within MigrationSurfaces")
  return ctx
}

export function MigrationSurfaces({ children }: { children: React.ReactNode }) {
  const { surface, amount, residualCount, error, continueRun, retry, dismiss } = useMigrationFlow()
  const [pitchVisible, setPitchVisible] = useState(false)
  const openSheet = useCallback(() => setPitchVisible(true), [])
  const closePitch = useCallback(() => setPitchVisible(false), [])
  const sheetValue = useMemo(() => ({ openSheet }), [openSheet])

  const cardVisible = surface.card != null

  return (
    <MigrationSheetContext.Provider value={sheetValue}>
      {children}
      {/* Top strip; the SwiftUI pill insets below the safe area. Only "confirm" takes touches. */}
      <NativeMigrationToastView
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: 120, zIndex: 200 }}
        pointerEvents={surface.toast?.state === "confirm" ? "auto" : "none"}
        visible={surface.toast != null}
        state={surface.toast?.state ?? "working"}
        onContinue={continueRun}
      />
      {/* Bottom terminal cards (done/failed only) — no scrim, never blocks the app. */}
      <NativeMigrationTerminalCardsView
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 320, zIndex: 200 }}
        pointerEvents={cardVisible ? "auto" : "none"}
        visible={cardVisible}
        // Derive from the surface, not the raw phase — an addressUpdate overlay must not blank a
        // visible terminal card into an invisible touch-eater.
        phase={surface.card === "success" ? "done" : surface.card === "failed" ? "failed" : "idle"}
        amount={amount}
        residualCount={residualCount}
        errorMessage={error}
        onRetry={retry}
        onDismiss={dismiss}
      />
      <MigrationStartSheetNative pitchVisible={pitchVisible} onClosePitch={closePitch} />
    </MigrationSheetContext.Provider>
  )
}
