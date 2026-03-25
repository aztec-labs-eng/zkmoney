import { requireNativeViewManager } from "expo-modules-core"
import React from "react"
import { Platform, View, type ViewProps } from "react-native"

// ─── Types ───────────────────────────────────────────────────────────────────

export interface CardData {
  id: string
  label: string
  title: string
  description: string
  step: number
  totalSteps: number
  hasImage?: boolean
  titleSize?: number
  imageName?: string
}

export interface TabConfig {
  name: string
  label: string
  icon: string // SF Symbol name
}

// ─── NativeHomeView ──────────────────────────────────────────────────────────

export interface NativeHomeViewProps extends ViewProps {
  cards: CardData[]
  onSearchTap?: () => void
  onScanTap?: () => void
  onNotificationTap?: () => void
  onAddFundsTap?: () => void
  onSendFundsTap?: () => void
  onCardTap?: (event: { nativeEvent: { id: string } }) => void
}

// ─── NativeTabBarView ────────────────────────────────────────────────────────

export interface NativeTabBarViewProps extends ViewProps {
  activeTab: string
  tabs: TabConfig[]
  onTabPress?: (event: { nativeEvent: { tab: string } }) => void
}

// ─── NativeAddFundsSheetView ─────────────────────────────────────────────────

export interface NativeAddFundsSheetViewProps extends ViewProps {
  visible: boolean
  onDismiss?: () => void
  onConnectWalletTap?: () => void
}

// ─── NativeSendFundsContactView ─────────────────────────────────────────────

export interface NativeSendFundsContactViewProps extends ViewProps {
  visible: boolean
  contactName: string
  contactTag: string
  onBack?: () => void
  onRequestTap?: () => void
  onSendTap?: () => void
}

// ─── NativeAccountCreationView ──────────────────────────────────────────────

export interface NativeAccountCreationViewProps extends ViewProps {
  isCreating: boolean
  status: string
  progress: number
  error: string
  onCreateTap?: () => void
}

// ─── Platform-specific view resolution ───────────────────────────────────────

const Fallback = (props: ViewProps) => React.createElement(View, props)

function resolveViews() {
  if (Platform.OS === "ios") {
    return {
      home: requireNativeViewManager<NativeHomeViewProps>("NativeHome") as React.ComponentType<NativeHomeViewProps>,
      tabBar: requireNativeViewManager<NativeTabBarViewProps>("NativeTabBar") as React.ComponentType<NativeTabBarViewProps>,
      addFundsSheet: requireNativeViewManager<NativeAddFundsSheetViewProps>("NativeAddFundsSheet") as React.ComponentType<NativeAddFundsSheetViewProps>,
      sendFundsContact: requireNativeViewManager<NativeSendFundsContactViewProps>("NativeSendFundsContact") as React.ComponentType<NativeSendFundsContactViewProps>,
      accountCreation: requireNativeViewManager<NativeAccountCreationViewProps>("NativeAccountCreation") as React.ComponentType<NativeAccountCreationViewProps>,
    }
  }
  return {
    home: Fallback as React.ComponentType<NativeHomeViewProps>,
    tabBar: Fallback as React.ComponentType<NativeTabBarViewProps>,
    addFundsSheet: Fallback as React.ComponentType<NativeAddFundsSheetViewProps>,
    sendFundsContact: Fallback as React.ComponentType<NativeSendFundsContactViewProps>,
    accountCreation: Fallback as React.ComponentType<NativeAccountCreationViewProps>,
  }
}

const views = resolveViews()

export const NativeHomeView = views.home
export const NativeTabBarView = views.tabBar
export const NativeAddFundsSheetView = views.addFundsSheet
export const NativeSendFundsContactView = views.sendFundsContact
export const NativeAccountCreationView = views.accountCreation
