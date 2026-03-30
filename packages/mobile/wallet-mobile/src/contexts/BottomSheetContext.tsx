import React, { createContext, useCallback, useContext, useState } from "react"

interface BottomSheetContextValue {
  sheetVisible: boolean
  setSheetVisible: (visible: boolean) => void
  tabBarHidden: boolean
  setTabBarHidden: (hidden: boolean) => void
}

const BottomSheetContext = createContext<BottomSheetContextValue>({
  sheetVisible: false,
  setSheetVisible: () => {},
  tabBarHidden: false,
  setTabBarHidden: () => {},
})

export function BottomSheetProvider({ children }: { children: React.ReactNode }) {
  const [sheetVisible, setSheetVisibleRaw] = useState(false)
  const [tabBarHidden, setTabBarHiddenRaw] = useState(false)

  const setSheetVisible = useCallback((visible: boolean) => {
    setSheetVisibleRaw(visible)
  }, [])

  const setTabBarHidden = useCallback((hidden: boolean) => {
    setTabBarHiddenRaw(hidden)
  }, [])

  return (
    <BottomSheetContext.Provider value={{ sheetVisible, setSheetVisible, tabBarHidden, setTabBarHidden }}>
      {children}
    </BottomSheetContext.Provider>
  )
}

export function useBottomSheet() {
  return useContext(BottomSheetContext)
}
