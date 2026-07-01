import React, { useState } from "react"
import { View, Text, TextInput, Pressable, StyleSheet, ScrollView } from "react-native"
import { useAssetContext, useAztecContext, useAccountContext } from "@obsidion/front-core"

import { parseU9StoreParams, storeUnclaimedDepositSmoke } from "./storeUnclaimedDepositSmoke"

/**
 * Dev-only floating panel for the U9 live send-smoke, mounted in `app/_layout.tsx`
 * only when `EXPO_PUBLIC_U9_SMOKE=true` (see `U9_SMOKE` in `src/config.ts`). Paste
 * the JSON the off-device `@obsidion/sdk` `u9:fund` script prints, tap Store to run
 * `store_unclaimed_deposit` in THIS PXE, then Balance to confirm before sending.
 *
 * Collapses to a small pill via Hide so it doesn't block the app's own Send flow.
 * `box-none` keeps the rest of the app tappable — the panel floats over the top.
 */
export function U9SmokePanel() {
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const [raw, setRaw] = useState("")
  const [status, setStatus] = useState("idle")
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  const onStore = async () => {
    if (!tokenService || !obsidionWallet || !obsidionAccount) {
      setStatus("wallet not ready")
      return
    }
    setBusy(true)
    setStatus("storing…")
    try {
      const params = parseU9StoreParams(raw.trim())
      await storeUnclaimedDepositSmoke(
        tokenService,
        obsidionWallet,
        obsidionAccount.getAddress(),
        params,
      )
      setStatus("stored ✓ — tap Balance, then send")
    } catch (e) {
      setStatus(`error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const onBalance = async () => {
    if (!tokenService) {
      setStatus("wallet not ready")
      return
    }
    setBusy(true)
    setStatus("reading balance…")
    try {
      const bal = await tokenService.getBalance()
      setStatus(`balance = ${bal.toString()} (raw)`)
    } catch (e) {
      setStatus(`error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  if (collapsed) {
    return (
      <View style={styles.collapsedContainer} pointerEvents="box-none">
        <Pressable style={styles.pill} onPress={() => setCollapsed(false)} hitSlop={8}>
          <Text style={styles.pillText}>U9 ▾</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <View style={styles.container} pointerEvents="box-none">
      <ScrollView style={styles.panel} keyboardShouldPersistTaps="handled">
        <View style={styles.titleRow}>
          <Text style={styles.title}>U9 smoke · store unclaimed deposit</Text>
          <Pressable style={styles.hideBtn} onPress={() => setCollapsed(true)} hitSlop={8}>
            <Text style={styles.hideBtnText}>Hide</Text>
          </Pressable>
        </View>
        <TextInput
          style={styles.input}
          value={raw}
          onChangeText={setRaw}
          placeholder='paste u9:fund JSON — {"leafIndex":"…","amount":"…",…}'
          placeholderTextColor="#888"
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View style={styles.row}>
          <Pressable
            style={[styles.btn, busy && styles.btnDisabled]}
            disabled={busy}
            onPress={onStore}
          >
            <Text style={styles.btnText}>Store</Text>
          </Pressable>
          <Pressable
            style={[styles.btn, busy && styles.btnDisabled]}
            disabled={busy}
            onPress={onBalance}
          >
            <Text style={styles.btnText}>Balance</Text>
          </Pressable>
        </View>
        <Text style={styles.status}>{status}</Text>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    left: 8,
    right: 8,
    top: 60,
    zIndex: 9999,
  },
  collapsedContainer: {
    position: "absolute",
    right: 8,
    top: 60,
    zIndex: 9999,
  },
  pill: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(12,12,14,0.94)",
    borderColor: "#3a3a3f",
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  pillText: {
    color: "#f5c518",
    fontSize: 12,
    fontWeight: "600",
  },
  panel: {
    maxHeight: 260,
    backgroundColor: "rgba(12,12,14,0.94)",
    borderColor: "#3a3a3f",
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  titleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  title: {
    color: "#f5c518",
    fontSize: 13,
    fontWeight: "600",
    flex: 1,
  },
  hideBtn: {
    backgroundColor: "#2a2a30",
    borderRadius: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    marginLeft: 8,
  },
  hideBtnText: {
    color: "#fff",
    fontSize: 12,
    fontWeight: "600",
  },
  input: {
    color: "#eee",
    backgroundColor: "#1a1a1d",
    borderColor: "#3a3a3f",
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    minHeight: 56,
    fontSize: 12,
  },
  row: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
  },
  btn: {
    flex: 1,
    backgroundColor: "#2a2a30",
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: "center",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  btnText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "600",
  },
  status: {
    color: "#bbb",
    fontSize: 12,
    marginTop: 8,
  },
})
