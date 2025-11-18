import { Token } from "@/utils/types"
import React from "react"
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
} from "react-native"
import { TokenCard } from "../ui/TokenCard"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { NetworkBanner } from "../ui/NetworkBanner"

interface SelectFaucetTokenProps {
  visible: boolean
  onClose: () => void
  tokens: Token[]
  onSelectToken: (token: Token) => void
  standalone?: boolean
}

export const SelectFaucetToken = ({
  onClose,
  tokens,
  onSelectToken,
}: SelectFaucetTokenProps) => {
  const handleSelectToken = (token: Token) => {
    onSelectToken(token)
  }

  return (
    <>
      <SendFlowHeader
        onClose={onClose}
        onBack={onClose}
        title="Select Token"
        backButton={true}
      />

      {/* Content */}
      <View style={styles.content}>
        <View style={styles.networkBannerContainer}>
          <NetworkBanner networkName="Testnet" />
        </View>

        <Text style={styles.sectionTitle}>Select Token</Text>
        <ScrollView
          style={styles.tokensList}
          contentContainerStyle={styles.tokensListContent}
          showsVerticalScrollIndicator={false}
        >
          {tokens.length === 0 ? (
            <Text style={styles.emptyText}>No tokens available</Text>
          ) : null}
          {tokens.map((token) => (
            <TokenCard
              key={token.address}
              token={token}
              onPress={handleSelectToken}
              noBalance={true}
            />
          ))}
        </ScrollView>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  networkBannerContainer: {
    paddingVertical: 32,
  },
  sectionTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 24.3,
    marginBottom: 24,
  },
  tokensList: {
    flex: 1,
    maxHeight: 400,
  },
  tokensListContent: {
    paddingBottom: 16,
  },
  emptyText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    marginTop: 20,
  },
})
