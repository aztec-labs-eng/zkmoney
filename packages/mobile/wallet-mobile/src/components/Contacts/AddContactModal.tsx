import React, { useState } from "react"
import {
  View,
  StyleSheet,
  Modal,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { AddContactForm } from "./AddContactForm"
import { SaveContactScreen } from "./SaveContactScreen"

interface AddContactModalProps {
  visible: boolean
  onClose: () => void
}

enum AddContactStep {
  Form = "Form",
  Saving = "Saving",
  Success = "Success",
  Failed = "Failed"
}

export const AddContactModal = ({
  visible,
  onClose,
}: AddContactModalProps) => {
  const [step, setStep] = useState<AddContactStep>(AddContactStep.Form)
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")

  const handleSaveContact = (contactName: string, contactAddress: string) => {
    setName(contactName)
    setAddress(contactAddress)
    setStep(AddContactStep.Saving)

    // Simulate saving contact
    setTimeout(() => {
      // Randomly succeed or fail for demo
      const success = Math.random() > 0.3
      if (success) {
        setStep(AddContactStep.Success)
      } else {
        setStep(AddContactStep.Failed)
      }
    }, 2000)
  }

  const handleClose = () => {
    setStep(AddContactStep.Form)
    setName("")
    setAddress("")
    onClose()
  }

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      onRequestClose={handleClose}
    >
      <View style={styles.overlay}>
        <SafeAreaView style={styles.modalContainer} edges={['bottom']}>
          {step === AddContactStep.Form && (
            <AddContactForm
              onClose={handleClose}
              onSave={handleSaveContact}
            />
          )}

          {(step === AddContactStep.Saving || step === AddContactStep.Success || step === AddContactStep.Failed) && (
            <SaveContactScreen
              onClose={handleClose}
              name={name}
              address={address}
              state={step}
            />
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
    minHeight: "70%",
    maxHeight: "85%",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 20,
  },
})
