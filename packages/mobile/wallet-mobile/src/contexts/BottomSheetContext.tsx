import React, { createContext, useCallback, useContext, useRef, useState } from "react"

interface BottomSheetContextValue {
  sheetVisible: boolean
  setSheetVisible: (visible: boolean) => void
  tabBarHidden: boolean
  setTabBarHidden: (hidden: boolean) => void
  onDepositFlowStart: () => void
  setDepositFlowStartHandler: (handler: () => void) => void
}

const BottomSheetContext = createContext<BottomSheetContextValue>({
  sheetVisible: false,
  setSheetVisible: () => {},
  tabBarHidden: false,
  setTabBarHidden: () => {},
  onDepositFlowStart: () => {},
  setDepositFlowStartHandler: () => {},
})

export function BottomSheetProvider({ children }: { children: React.ReactNode }) {
  const [sheetVisible, setSheetVisibleRaw] = useState(false)
  const [tabBarHidden, setTabBarHiddenRaw] = useState(false)
  const depositFlowHandlerRef = useRef<() => void>(() => {})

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

  return (
    <BottomSheetContext.Provider
      value={{
        sheetVisible,
        setSheetVisible,
        tabBarHidden,
        setTabBarHidden,
        onDepositFlowStart,
        setDepositFlowStartHandler,
      }}
    >
      {children}
    </BottomSheetContext.Provider>
  )
}

export function useBottomSheet() {
  return useContext(BottomSheetContext)
}
