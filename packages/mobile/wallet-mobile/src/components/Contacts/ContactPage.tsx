import { View, Text, Modal, StyleSheet, TouchableOpacity } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { PrimaryButton } from "../ui"
import Icon from "react-native-vector-icons/Feather"
import { useState } from "react"
import { Contact } from "@/utils/types"
import { RecentContactCard } from "../ui/RecentContactCard"
import { AddContactModal } from "./AddContactModal"

interface ContactsPageProps {
  visible: boolean
  onClose: () => void
}

export const ContactsPage = ({ visible, onClose }: ContactsPageProps) => {
  const [addContact, setAddContact] = useState(false)
  // TODO: Wire to real contacts from useAddressBook
  const recentWallets: Contact[] = []

  const handleAddContact = () => {
    setAddContact(true)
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
            title="Contacts"
            backButton={true}
            closeButton={false}
          />
          <View style={styles.content}>
            <View style={styles.contactsList}>
              {recentWallets.length === 0 ? (
                <Text style={styles.emptyText}>No contacts available</Text>
              ) : (
                recentWallets.map((contact: Contact, index: number) => (
                  <RecentContactCard
                    key={index}
                    contact={contact}
                    onPress={(contact) => console.log("Selected contact:", contact.name)}
                  />
                ))
              )}
            </View>
          </View>

          <View style={styles.buttonWrapper}>
            <PrimaryButton
              text="Add New Contact"
              onPress={handleAddContact}
              primary={true}
              icon={<Icon name="plus" size={24} color="white" />}
              iconPosition="right"
            />
          </View>
          {/* Add Contact Modal */}
          {addContact && (
            <AddContactModal visible={addContact} onClose={() => setAddContact(false)} />
          )}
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
  contactsList: {
    gap: 24,
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
})
