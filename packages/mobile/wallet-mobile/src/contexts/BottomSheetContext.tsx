import React, { createContext, useCallback, useContext, useRef, useState } from "react"

interface WalletInfo {
  id: string
  name: string
  image_url?: string
}

interface WithdrawLinkedWalletParams {
  address: string
  alias?: string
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
  /** Open the L2→L1 withdraw flow pre-targeted at a linked wallet. Fired from
   *  the Activity tab; handled by the Home tab which hosts WithdrawFlowNative. */
  onWithdrawFlowStartForLinkedWallet: (params: WithdrawLinkedWalletParams) => void
  setWithdrawFlowStartForLinkedWalletHandler: (
    handler: (params: WithdrawLinkedWalletParams) => void,
  ) => void
  /** Open the top-level L2→L1 withdraw flow from the Payments onchain sheet. */
  onWithdrawFlowStart: () => void
  setWithdrawFlowStartHandler: (handler: () => void) => void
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
  onWithdrawFlowStartForLinkedWallet: () => {},
  setWithdrawFlowStartForLinkedWalletHandler: () => {},
  onWithdrawFlowStart: () => {},
  setWithdrawFlowStartHandler: () => {},
})

export function BottomSheetProvider({ children }: { children: React.ReactNode }) {
  const [sheetVisible, setSheetVisibleRaw] = useState(false)
  const [tabBarHidden, setTabBarHiddenRaw] = useState(false)
  const depositFlowHandlerRef = useRef<() => void>(() => {})
  const walletHistoryHandlerRef = useRef<(depositAddress: string) => void>(() => {})
  const depositWithWalletHandlerRef = useRef<(wallet: WalletInfo) => void>(() => {})
  const withdrawForLinkedWalletHandlerRef = useRef<
    (params: WithdrawLinkedWalletParams) => void
  >(() => {})
  const withdrawFlowHandlerRef = useRef<() => void>(() => {})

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

  const onWithdrawFlowStartForLinkedWallet = useCallback(
    (params: WithdrawLinkedWalletParams) => {
      withdrawForLinkedWalletHandlerRef.current(params)
    },
    [],
  )

  const setWithdrawFlowStartForLinkedWalletHandler = useCallback(
    (handler: (params: WithdrawLinkedWalletParams) => void) => {
      withdrawForLinkedWalletHandlerRef.current = handler
    },
    [],
  )

  const onWithdrawFlowStart = useCallback(() => {
    withdrawFlowHandlerRef.current()
  }, [])

  const setWithdrawFlowStartHandler = useCallback((handler: () => void) => {
    withdrawFlowHandlerRef.current = handler
  }, [])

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
        onWithdrawFlowStartForLinkedWallet,
        setWithdrawFlowStartForLinkedWalletHandler,
        onWithdrawFlowStart,
        setWithdrawFlowStartHandler,
      }}
    >
      {children}
    </BottomSheetContext.Provider>
  )
}

export function useBottomSheet() {
  return useContext(BottomSheetContext)
}
