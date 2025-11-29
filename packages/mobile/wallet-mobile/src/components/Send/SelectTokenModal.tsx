
import { Token } from "@/utils/types"
import React from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
} from "react-native"
import { SendFlowHeader } from "./SendFlowHeader"
import { TokenCard } from "../ui/TokenCard"

interface SelectTokenModalProps {
  visible: boolean
  onClose: () => void
  tokens: Token[]
  onSelectToken: (token: Token) => void
  standalone?: boolean
}

export const SelectTokenModal = ({
  visible,
  onClose,
  tokens,
  onSelectToken,
  standalone = true,
}: SelectTokenModalProps) => {

  const handleSelectToken = (token: Token) => {
    onSelectToken(token)
  }

  const content = (
    <>
      <SendFlowHeader
        onClose={onClose}
        onBack={() => {}}
        title="Select Token"
        backButton={false}
      />

      {/* Content */}
      <View style={styles.content}>
        <Text style={styles.sectionTitle}>Select Token</Text>

        <ScrollView
          style={styles.tokensList}
          contentContainerStyle={styles.tokensListContent}
          showsVerticalScrollIndicator={false}
        >
          {tokens.length === 0 ? (
            <Text style={styles.emptyText}>No tokens available</Text>
          ) : null}
          {tokens.map((token) => {
            console.log('Rendering token:', token.name);
            return (
              <TokenCard
                key={token.address}
                token={token}
                onPress={handleSelectToken}
              />
            )
          })}
        </ScrollView>
      </View>
    </>
  )

  if (standalone) {
    return (
      <Modal
        visible={visible}
        transparent={true}
        animationType="slide"
        onRequestClose={onClose}
      >
        {content}
      </Modal>
    )
  }

  return content
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 40,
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

