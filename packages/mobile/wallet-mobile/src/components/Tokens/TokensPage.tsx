import { View, Text, Modal, StyleSheet } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { PrimaryButton, TokenCard } from "../ui"
import Icon from "react-native-vector-icons/Feather"
import { useState } from "react"
import { Token } from "@/utils/types"
import { FaucetFlowModal } from "../Faucet"

interface TokensPageProps {
  visible: boolean
  onClose: () => void
}

export const TokensPage = ({ visible, onClose }: TokensPageProps) => {
  const [showFaucetAssets, setShowFaucetAssets] = useState(false)
  // TODO: Wire to real tokens from useAssetContext
  const tokens: Token[] = []

  const handleAddFaucetAssets = () => {
    setShowFaucetAssets(true)
  }

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <SafeAreaView style={styles.modalContainer} edges={["bottom"]}>
          <SendFlowHeader
            onClose={() => {}}
            onBack={onClose}
            title="Your Tokens"
            backButton={true}
            closeButton={false}
          />
          <View style={styles.content}>
            {tokens.length === 0 ? <Text style={styles.emptyText}>No tokens available</Text> : null}
            {tokens.map((token) => {
              console.log("Rendering token:", token.name)
              return (
                // TODO: Maybe we can shpw the
                <TokenCard key={token.address} token={token} />
              )
            })}
          </View>

          <View style={styles.buttonWrapper}>
            <PrimaryButton
              text="Add Faucet Assets"
              onPress={handleAddFaucetAssets}
              primary={true}
              icon={<Icon name="plus" size={24} color="white" />}
              iconPosition="right"
            />
          </View>
          <FaucetFlowModal
            visible={showFaucetAssets}
            onClose={() => setShowFaucetAssets(false)}
            tokens={tokens}
          />
        </SafeAreaView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(3, 3, 3, 0.8)",
    justifyContent: "flex-end",
  },
  modalContainer: {
    backgroundColor: "#111534",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 50,
    minHeight: "100%",
  },
  emptyText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    marginTop: 20,
  },
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 24,
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
})
