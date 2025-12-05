import React, { useState } from "react"
import {
  View,
  Text,
  StyleSheet,
} from "react-native"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { AddressInput } from "../ui"
import { PrimaryButton } from "../ui"

interface AddContactFormProps {
  onClose: () => void
  onSave: (name: string, address: string) => void
}

enum FormStep {
  Editing = "Editing",
  Summary = "Summary"
}

export const AddContactForm = ({
  onClose,
  onSave,
}: AddContactFormProps) => {
  const [step, setStep] = useState<FormStep>(FormStep.Editing)
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [isValidAddress, setIsValidAddress] = useState(false)
  const [editingAddress, setEditingAddress] = useState(false)
  const [editingName, setEditingName] = useState(false)

  const handleAddressChange = (addr: string, isValid: boolean) => {
    setIsValidAddress(isValid)
    setAddress(addr)
  }

  const handleNameChange = (nameValue: string) => {
    setName(nameValue)
  }

  const handleNext = () => {
    if (step === FormStep.Editing) {
      setStep(FormStep.Summary)
    } else if (step === FormStep.Summary) {
      onSave(name, address)
    }
  }

  const handleBack = () => {
    if (step === FormStep.Summary) {
      setStep(FormStep.Editing)
    } else {
      onClose()
    }
  }

  const handleEditAddress = () => {
    setEditingAddress(!editingAddress)
  }

  const handleEditName = () => {
    setEditingName(!editingName)
  }

  const getTitle = () => {
    return step === FormStep.Editing ? "Add New Contact" : "Summary"
  }

  const getButtonText = () => {
    return step === FormStep.Editing ? "Confirm Details" : "Save Contact"
  }

  return (
    <>
      <SendFlowHeader
        onClose={onClose}
        onBack={handleBack}
        title={getTitle()}
        backButton={true}
      />

      {/* Content */}
      <View style={styles.content}>
        {step === FormStep.Editing ? (
          <>
            <View style={styles.titleWrapper}>
              <Text style={styles.sectionTitle}>Wallet Address</Text>
            </View>

            <AddressInput
              onChange={handleAddressChange}
              value={address}
              placeholder="Wallet Address"
              pasteButtonText={true}
            />

            <View style={styles.titleWrapper}>
              <Text style={styles.sectionTitle}>Name</Text>
            </View>

            <AddressInput
              onChange={handleNameChange}
              value={name}
              placeholder="'John Smith'"
              pasteButtonText={false}
            />
          </>
        ) : (
          <>
            <View style={styles.titleWrapper}>
              <Text style={styles.sectionTitle}>Wallet Address</Text>
            </View>

            <AddressInput
              onChange={handleAddressChange}
              value={address}
              placeholder="Wallet Address"
              pasteButtonText={editingAddress}
              showEditButton={!editingAddress}
              onEdit={handleEditAddress}
            />

            <View style={styles.titleWrapper}>
              <Text style={styles.sectionTitle}>Name</Text>
            </View>

            <AddressInput
              onChange={handleNameChange}
              value={name}
              placeholder="'John Smith'"
              pasteButtonText={editingName}
              showEditButton={!editingName}
              onEdit={handleEditName}
            />
          </>
        )}
      </View>

      <View style={styles.buttonWrapper}>
        <PrimaryButton
          text={getButtonText()}
          primary={true}
          onPress={handleNext}
        />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingTop: 32,
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  titleWrapper: {
    paddingLeft: 16,
    paddingBottom: 4,
  },
  sectionTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 16,
    color: "#efefef",
    letterSpacing: 0.3,
  },
  buttonWrapper: {
    paddingBottom: 16,
    paddingHorizontal: 16,
  },
})
