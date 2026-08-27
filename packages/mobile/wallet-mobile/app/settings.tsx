import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import React, { useCallback, useEffect, useState } from "react"
import { View, Text, StyleSheet, Alert, TouchableOpacity, ScrollView } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { useAztecContext, useAssetContext, useBalance } from "@obsidion/front-core"
import { computeFeePayerBalanceStorageSlot } from "@aztec/protocol-contracts/fee-juice"
import { ContractService, DEFAULT_CONTRACTS } from "@obsidion/sdk"

import { TOKEN_DECIMALS } from "../src/wallet/config"
import { useEnrollment } from "../src/contexts/EnrollmentContext"
import { AppAttestStorage } from "../src/platform/appAttest/AppAttestStorage"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
  getAppAttestVkey,
} from "../src/platform/appAttest/appAttestCircuit"
import { Fieldable } from "@aztec/foundation/serialize"
import { logger } from "@/utils/logger"

export default function SettingsScreen() {
  const insets = useSafeAreaInsets()
  const { state, isEnrolling, enroll, reset } = useEnrollment()
  const { obsidionWallet } = useAztecContext()
  const { walletAsset } = useBalance()
  const { loadAssets } = useAssetContext()
  const [refreshingBalance, setRefreshingBalance] = useState(false)
  const [proofFieldCount, setProofFieldCount] = useState<number | null>(null)
  const [fpcBalance, setFpcBalance] = useState<string | null>(null)
  const [fpcAddress, setFpcAddress] = useState<string | null>(null)
  const [balanceLoading, setBalanceLoading] = useState(false)
  const [vkeyHash, setVkeyHash] = useState<string | null>(null)
  const [tokenDebug, setTokenDebug] = useState<{
    address: string
    symbol: string
    decimals: number
    balance: string
    fpcAddress: string
  } | null>(null)

  const refreshStatus = useCallback(async () => {
    const storage = AppAttestStorage.get()
    const cached = await storage.getCachedProof()
    setProofFieldCount(cached ? cached.proofFields.length : null)

    // Prefer the hash recorded with the cached proof; otherwise compute from
    // the bundled vkey (useful pre-enrollment or when the cache is empty).
    if (cached?.vkeyHash) {
      setVkeyHash(cached.vkeyHash)
    } else {
      const hash = await poseidon2Hash(getAppAttestVkey() as unknown as Fieldable[])
      const hashStr = (hash as any).toString()
      setVkeyHash(hashStr)
      logger.log(`[Settings] VKey hash (computed): ${hashStr}`)
    }
  }, [])

  const fetchFpcBalance = useCallback(async () => {
    if (!obsidionWallet) return
    setBalanceLoading(true)
    try {
      const fpcAddress = await ContractService.getInstance().getContractAddress(
        DEFAULT_CONTRACTS.obsidionFPC,
      )
      if (!fpcAddress) throw new Error("FPC address not found")

      setFpcAddress(fpcAddress.toString())
      const protocolAddresses = await obsidionWallet.node.getProtocolContractAddresses()
      const storageSlot = await computeFeePayerBalanceStorageSlot(fpcAddress)
      const balance = await obsidionWallet.node.getPublicStorageAt(
        "latest",
        protocolAddresses.feeJuice,
        storageSlot,
      )
      logger.log("[Settings] FPC balance:", balance.toBigInt().toString())
      setFpcBalance(balance.toBigInt().toString())
    } catch (e) {
      logger.warn("[Settings] Failed to fetch FPC balance:", e)
      setFpcBalance("error")
    } finally {
      setBalanceLoading(false)
    }
  }, [obsidionWallet])

  const fetchTokenDebug = useCallback(async () => {
    try {
      const contractService = ContractService.getInstance()
      const tokenAddress = await contractService.getContractAddress("assertedToken")
      const fpcAddr = await contractService.getContractAddress("obsidionFPC")
      setTokenDebug({
        address: tokenAddress?.toString() ?? "not found",
        symbol: walletAsset?.symbol ?? "—",
        decimals: walletAsset?.decimals ?? 0,
        balance: walletAsset?.balance?.toString() ?? "—",
        fpcAddress: fpcAddr?.toString() ?? "not found",
      })
    } catch (e) {
      logger.warn("[Settings] Token debug fetch failed:", e)
    }
  }, [walletAsset])

  const handleRefreshBalance = useCallback(async () => {
    if (refreshingBalance) return
    setRefreshingBalance(true)
    try {
      const contractService = ContractService.getInstance()
      const tokenAddress = await contractService.getContractAddress("assertedToken")
      if (!tokenAddress) {
        logger.warn("[Settings] token address not found")
        return
      }
      logger.log("[Settings] Refreshing balance at:", tokenAddress.toString())
      await loadAssets({
        bypassLoadingCheck: true,
        skipLocal: true,
        tokensToUpdateBalance: [
          {
            address: tokenAddress.toString(),
            symbol: WALLET_TOKEN_SYMBOL,
            decimals: TOKEN_DECIMALS,
            name: WALLET_TOKEN_SYMBOL,
          },
        ],
      })
      logger.log("[Settings] Balance refresh complete")
    } catch (e) {
      logger.warn("[Settings] Balance refresh failed:", e)
    } finally {
      setRefreshingBalance(false)
    }
  }, [loadAssets, refreshingBalance])

  useEffect(() => {
    refreshStatus()
    fetchFpcBalance()
    fetchTokenDebug()
  }, [state, refreshStatus, fetchFpcBalance, fetchTokenDebug])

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
    // getAppAttestCircuitManifest throws when no manifest is bundled for the canonical
    // generation. An escaping throw in an onPress handler is fatal in a release build.
    try {
      enroll(getAppAttestCircuitManifest(), getAppAttestVkBase64())
    } catch (err) {
      Alert.alert("Enrollment unavailable", err instanceof Error ? err.message : String(err))
    }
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
            value={`${fpcAddress?.slice(0, 8)}...${fpcAddress?.slice(-6)}`}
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
                  : fpcBalance ?? "—"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <Text style={styles.sectionTitle}>Token Debug (Quote FPC)</Text>

        <View style={styles.card}>
          <StatusRow
            label={`${WALLET_TOKEN_SYMBOL} Address`}
            value={
              tokenDebug
                ? `${tokenDebug.address.slice(0, 8)}...${tokenDebug.address.slice(-6)}`
                : "Loading..."
            }
            color="#9ca3af"
          />
          <View style={styles.divider} />
          <StatusRow label="Symbol" value={tokenDebug?.symbol ?? "—"} color="#9ca3af" />
          <View style={styles.divider} />
          <StatusRow
            label="Decimals"
            value={tokenDebug?.decimals?.toString() ?? "—"}
            color="#9ca3af"
          />
          <View style={styles.divider} />
          <StatusRow
            label="Balance"
            value={tokenDebug?.balance ?? "—"}
            color={
              tokenDebug?.balance && tokenDebug.balance !== "—" && tokenDebug.balance !== "0"
                ? "#34d399"
                : "#9ca3af"
            }
          />
          <View style={styles.divider} />
          <StatusRow
            label="FPC Address"
            value={
              tokenDebug
                ? `${tokenDebug.fpcAddress.slice(0, 8)}...${tokenDebug.fpcAddress.slice(-6)}`
                : "Loading..."
            }
            color="#9ca3af"
          />
          <View style={styles.divider} />
          <TouchableOpacity
            style={[
              styles.button,
              styles.primaryButton,
              refreshingBalance && styles.disabledButton,
            ]}
            onPress={handleRefreshBalance}
            disabled={refreshingBalance}
          >
            <Text style={[styles.primaryButtonText, refreshingBalance && styles.disabledText]}>
              {refreshingBalance ? "Refreshing..." : "Refresh Balance"}
            </Text>
          </TouchableOpacity>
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
