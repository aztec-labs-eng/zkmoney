import React, { createContext, useContext, useState, ReactNode } from "react"
import { PaymentLinkModal } from "../components/PaymentLinkModal"

// Define the type for the payment link data
export interface PaymentLinkData {
  paymentLink: string
  email: string
  amount: string
  symbol: string
  price: number
}

// Define the context type
interface PaymentLinkContextType {
  showPaymentLinkModal: (data: PaymentLinkData, emailSent: boolean) => void
  hidePaymentLinkModal: () => void
}

// Create the context with default values
const PaymentLinkContext = createContext<PaymentLinkContextType>({
  showPaymentLinkModal: () => {},
  hidePaymentLinkModal: () => {},
})

// Custom hook to use the context
export const usePaymentLinkContext = () => useContext(PaymentLinkContext)

// Provider component
export const PaymentLinkProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [paymentLinkData, setPaymentLinkData] = useState<PaymentLinkData | null>(null)
  const [emailSent, setEmailSent] = useState(false)

  const showPaymentLinkModal = (data: PaymentLinkData, emailSent: boolean) => {
    setPaymentLinkData(data)
    setEmailSent(emailSent)
    setIsModalOpen(true)
  }

  const hidePaymentLinkModal = () => {
    setIsModalOpen(false)
  }

  return (
    <PaymentLinkContext.Provider
      value={{
        showPaymentLinkModal,
        hidePaymentLinkModal,
      }}
    >
      {children}
      {isModalOpen && paymentLinkData && (
        <PaymentLinkModal
          paymentLinkData={paymentLinkData}
          emailSent={emailSent}
          onClose={hidePaymentLinkModal}
        />
      )}
    </PaymentLinkContext.Provider>
  )
}
