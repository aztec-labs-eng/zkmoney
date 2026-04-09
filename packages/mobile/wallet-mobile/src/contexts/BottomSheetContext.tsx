import React, { createContext, useCallback, useContext, useRef, useState } from "react"

interface WalletInfo {
  id: string
  name: string
  image_url?: string
}

interface BottomSheetContextValue {
  sheetVisible: boolean
  setSheetVisible: (visible: boolean) => void
  tabBarHidden: boolean
  setTabBarHidden: (hidden: boolean) => void
  onDepositFlowStart: () => void
  setDepositFlowStartHandler: (handler: () => void) => void
  /** Open the WalletHistory screen for a specific (historical) deposit. */
  onWalletHistoryOpen: (depositAddress: string) => void
  setWalletHistoryOpenHandler: (handler: (depositAddress: string) => void) => void
  /** Open the deposit flow pre-connected to a specific wallet (skip picker). */
  onDepositFlowStartWithWallet: (wallet: WalletInfo) => void
  setDepositFlowStartWithWalletHandler: (handler: (wallet: WalletInfo) => void) => void
}

const BottomSheetContext = createContext<BottomSheetContextValue>({
  sheetVisible: false,
  setSheetVisible: () => {},
  tabBarHidden: false,
  setTabBarHidden: () => {},
  onDepositFlowStart: () => {},
  setDepositFlowStartHandler: () => {},
  onWalletHistoryOpen: () => {},
  setWalletHistoryOpenHandler: () => {},
  onDepositFlowStartWithWallet: () => {},
  setDepositFlowStartWithWalletHandler: () => {},
})

export function BottomSheetProvider({ children }: { children: React.ReactNode }) {
  const [sheetVisible, setSheetVisibleRaw] = useState(false)
  const [tabBarHidden, setTabBarHiddenRaw] = useState(false)
  const depositFlowHandlerRef = useRef<() => void>(() => {})
  const walletHistoryHandlerRef = useRef<(depositAddress: string) => void>(() => {})
  const depositWithWalletHandlerRef = useRef<(wallet: WalletInfo) => void>(() => {})

  const setSheetVisible = useCallback((visible: boolean) => {
    setSheetVisibleRaw(visible)
  }, [])

  const setTabBarHidden = useCallback((hidden: boolean) => {
    setTabBarHiddenRaw(hidden)
  }, [])

  const onDepositFlowStart = useCallback(() => {
    depositFlowHandlerRef.current()
  }, [])

  const setDepositFlowStartHandler = useCallback((handler: () => void) => {
    depositFlowHandlerRef.current = handler
  }, [])

  const onWalletHistoryOpen = useCallback((depositAddress: string) => {
    walletHistoryHandlerRef.current(depositAddress)
  }, [])

  const setWalletHistoryOpenHandler = useCallback(
    (handler: (depositAddress: string) => void) => {
      walletHistoryHandlerRef.current = handler
    },
    [],
  )

  const onDepositFlowStartWithWallet = useCallback((wallet: WalletInfo) => {
    depositWithWalletHandlerRef.current(wallet)
  }, [])

  const setDepositFlowStartWithWalletHandler = useCallback(
    (handler: (wallet: WalletInfo) => void) => {
      depositWithWalletHandlerRef.current = handler
    },
    [],
  )

  return (
    <BottomSheetContext.Provider
      value={{
        sheetVisible,
        setSheetVisible,
        tabBarHidden,
        setTabBarHidden,
        onDepositFlowStart,
        setDepositFlowStartHandler,
        onWalletHistoryOpen,
        setWalletHistoryOpenHandler,
        onDepositFlowStartWithWallet,
        setDepositFlowStartWithWalletHandler,
      }}
    >
      {children}
    </BottomSheetContext.Provider>
  )
}

export function useBottomSheet() {
  return useContext(BottomSheetContext)
}
