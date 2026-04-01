import React, { useCallback, useEffect, useState } from "react"
import { View, Text, StyleSheet, Alert, TouchableOpacity, ScrollView } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { useAztecContext } from "@obsidion/front-core"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeFeePayerBalanceStorageSlot } from "@aztec/protocol-contracts/fee-juice"

import { useSponsorZk } from "../../src/contexts/SponsorZkContext"
import { AppAttestStorage } from "../../src/backend/AppAttestStorage"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
  getAppAttestVkey,
} from "../../src/backend/appAttestCircuit"
import { Fieldable } from "@aztec/foundation/serialize"

const OBSIDION_FPC_ADDRESS = "0x1c159e671f74b6b6ddeddf8450791d100f33a67b032d3fd81da0d247db13bc7c"

export default function SettingsScreen() {
  const insets = useSafeAreaInsets()
  const { state, isEnrolling, enroll, reset } = useSponsorZk()
  const { obsidionWallet } = useAztecContext()
  const [proofFieldCount, setProofFieldCount] = useState<number | null>(null)
  const [fpcBalance, setFpcBalance] = useState<string | null>(null)
  const [balanceLoading, setBalanceLoading] = useState(false)
  const [vkeyHash, setVkeyHash] = useState<string | null>(null)

  const refreshStatus = useCallback(async () => {
    const storage = AppAttestStorage.get()
    const fields = await storage.getCachedProofFields()
    setProofFieldCount(fields ? fields.length : null)
    const enrollment = await storage.getEnrollment()
    if (enrollment?.vkeyHash) {
      setVkeyHash(enrollment.vkeyHash)
    } else {
      // Fallback: compute from bundled vkey (for enrollments before vkeyHash was stored)
      const hash = await poseidon2Hash(getAppAttestVkey() as unknown as Fieldable[])
      const hashStr = (hash as any).toString()
      setVkeyHash(hashStr)
      console.log(`[Settings] VKey hash (computed): ${hashStr}`)
    }
  }, [])

  const fetchFpcBalance = useCallback(async () => {
    if (!obsidionWallet) return
    setBalanceLoading(true)
    try {
      const fpcAddress = AztecAddress.fromString(OBSIDION_FPC_ADDRESS)
      const protocolAddresses = await obsidionWallet.node.getProtocolContractAddresses()
      const storageSlot = await computeFeePayerBalanceStorageSlot(fpcAddress)
      const balance = await obsidionWallet.node.getPublicStorageAt(
        "latest",
        protocolAddresses.feeJuice,
        storageSlot,
      )
      console.log("[Settings] FPC balance:", balance.toBigInt().toString())
      setFpcBalance(balance.toBigInt().toString())
    } catch (e) {
      console.warn("[Settings] Failed to fetch FPC balance:", e)
      setFpcBalance("error")
    } finally {
      setBalanceLoading(false)
    }
  }, [obsidionWallet])

  useEffect(() => {
    refreshStatus()
    fetchFpcBalance()
  }, [state, refreshStatus, fetchFpcBalance])

  const handleClear = useCallback(() => {
    Alert.alert(
      "Clear Enrollment",
      "This will delete the cached proof and enrollment data. You will need to re-enroll (~12s) to use ZK sponsored transactions.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            await AppAttestStorage.get().clearAll()
            await reset()
            await refreshStatus()
          },
        },
      ],
    )
  }, [refreshStatus, reset])

  const handleEnroll = useCallback(() => {
    const manifest = getAppAttestCircuitManifest()
    const vk = getAppAttestVkBase64()
    enroll(manifest, vk)
  }, [enroll])

  const enrolled = state === "enrolled"
  const hasProof = proofFieldCount !== null && proofFieldCount > 0

  return (
    <View style={[styles.container, { paddingTop: insets.top + 16 }]}>
      <Text style={styles.title}>Settings</Text>

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner}>
        <Text style={styles.sectionTitle}>App Attest / ZK Sponsor</Text>

        <View style={styles.card}>
          <StatusRow
            label="Enrollment"
            value={enrolled ? "Enrolled" : isEnrolling ? "Enrolling..." : "Not enrolled"}
            color={enrolled ? "#34d399" : isEnrolling ? "#fbbf24" : "#9ca3af"}
          />
          <View style={styles.divider} />
          <StatusRow
            label="Cached Proof"
            value={hasProof ? `Cached (${proofFieldCount} fields)` : "Not cached"}
            color={hasProof ? "#34d399" : "#9ca3af"}
          />
          <View style={styles.divider} />
          <StatusRow label="State" value={state} color="#9ca3af" />
          <View style={styles.divider} />
          <StatusRow
            label="VKey Hash"
            value={vkeyHash ? `${vkeyHash.slice(0, 10)}...${vkeyHash.slice(-6)}` : "Computing..."}
            color="#9ca3af"
          />
        </View>

        <Text style={styles.sectionTitle}>ObsidionFPC Contract</Text>

        <View style={styles.card}>
          <StatusRow
            label="Address"
            value={`${OBSIDION_FPC_ADDRESS.slice(0, 8)}...${OBSIDION_FPC_ADDRESS.slice(-6)}`}
            color="#9ca3af"
          />
          <View style={styles.divider} />
          <View style={styles.statusRow}>
            <Text style={styles.statusLabel}>Fee Juice Balance</Text>
            <TouchableOpacity onPress={fetchFpcBalance} disabled={balanceLoading}>
              <Text
                style={[
                  styles.statusValue,
                  { color: fpcBalance && fpcBalance !== "error" ? "#34d399" : "#9ca3af" },
                ]}
              >
                {balanceLoading
                  ? "Loading..."
                  : fpcBalance === "error"
                    ? "Error"
                    : (fpcBalance ?? "—")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.buttonGroup}>
          <TouchableOpacity
            style={[styles.button, styles.dangerButton]}
            onPress={handleClear}
            disabled={isEnrolling}
          >
            <Text style={styles.dangerButtonText}>Clear Enrollment & Proof</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.button,
              styles.primaryButton,
              (enrolled || isEnrolling) && styles.disabledButton,
            ]}
            onPress={handleEnroll}
            disabled={enrolled || isEnrolling}
          >
            <Text
              style={[styles.primaryButtonText, (enrolled || isEnrolling) && styles.disabledText]}
            >
              {isEnrolling ? "Enrolling..." : enrolled ? "Already Enrolled" : "Enroll"}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </View>
  )
}

function StatusRow({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <View style={styles.statusRow}>
      <Text style={styles.statusLabel}>{label}</Text>
      <View style={styles.statusValueRow}>
        <View style={[styles.statusDot, { backgroundColor: color }]} />
        <Text style={[styles.statusValue, { color }]}>{value}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
  },
  title: {
    fontSize: 20,
    fontWeight: "600",
    color: "#efefef",
    paddingHorizontal: 20,
    marginBottom: 24,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    paddingHorizontal: 20,
    paddingBottom: 120,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "500",
    color: "#9ca3af",
    marginBottom: 12,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: "#1c203d",
    borderRadius: 16,
    padding: 16,
    marginBottom: 24,
  },
  divider: {
    height: 1,
    backgroundColor: "#3e415a",
    marginVertical: 12,
  },
  statusRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  statusLabel: {
    fontSize: 15,
    fontWeight: "500",
    color: "#efefef",
  },
  statusValueRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusValue: {
    fontSize: 14,
    fontWeight: "500",
  },
  buttonGroup: {
    gap: 12,
  },
  button: {
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
  },
  dangerButton: {
    backgroundColor: "#2d1b1b",
    borderWidth: 1,
    borderColor: "#7f1d1d",
  },
  dangerButtonText: {
    color: "#ef4444",
    fontSize: 16,
    fontWeight: "600",
  },
  primaryButton: {
    backgroundColor: "#7962ff",
  },
  primaryButtonText: {
    color: "#efefef",
    fontSize: 16,
    fontWeight: "600",
  },
  disabledButton: {
    backgroundColor: "#3e415a",
  },
  disabledText: {
    color: "#6b7280",
  },
})
