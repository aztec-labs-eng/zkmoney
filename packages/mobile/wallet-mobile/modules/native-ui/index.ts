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
  hasGradientBackground?: boolean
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
  onProfileTap?: () => void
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

// ─── NativeNewPaymentView ────────────────────────────────────────────────────

export interface NativeNewPaymentViewProps extends ViewProps {
  visible: boolean
  onBack?: () => void
  onContactTap?: (event: { nativeEvent: { id: string; name: string; tag: string } }) => void
  onNewContactTap?: () => void
  onGoToContactsTap?: () => void
  onPaymentMethodTap?: (event: { nativeEvent: { id: string } }) => void
  onDepositTap?: () => void
}

// ─── NativeSendFundsContactView ─────────────────────────────────────────────

export interface NativeSendFundsContactViewProps extends ViewProps {
  visible: boolean
  contactName: string
  contactTag: string
  step: "amount" | "confirm" | "sending" | "success" | "failed"
  amount: string
  fee: string
  errorMessage: string
  provingStage: string
  provingElapsed: number
  onBack?: () => void
  onAmountEntered?: (event: { nativeEvent: { amount: string } }) => void
  onConfirmTap?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeAccountCreationView ──────────────────────────────────────────────

export interface NativeAccountCreationViewProps extends ViewProps {
  isCreating: boolean
  status: string
  progress: number
  error: string
  onCreateTap?: () => void
}

// ─── NativeOnboardingView ───────────────────────────────────────────────────

export interface NativeOnboardingViewProps extends ViewProps {
  step: string
  isCreating: boolean
  creationStatus: string
  creationError: string
  tagInput?: string
  tagError?: string
  isRegistering?: boolean
  onNext?: () => void
  onSkip?: () => void
  onCreateAccount?: () => void
  onClaimTag?: (event: { nativeEvent: { tag: string } }) => void
  onTagInputChanged?: (event: { nativeEvent: { text: string } }) => void
  onMaybeLater?: () => void
}

// ─── NativeContactPaymentHistoryView ────────────────────────────────────────

export interface NativeContactPaymentHistoryViewProps extends ViewProps {
  visible: boolean
  contactName: string
  contactTag: string
  transactions: string
  onBack?: () => void
  onSend?: () => void
  onRequest?: () => void
  onMoreTap?: () => void
}

// ─── NativeProfileView ──────────────────────────────────────────────────────

export interface NativeProfileViewProps extends ViewProps {
  visible: boolean
  tag: string
  l2Address: string
  isEditing?: boolean
  editError?: string
  isRecovering?: boolean
  recoveryStatus?: string
  onBack?: () => void
  onEditTag?: () => void
  onRecoverSigningKey?: () => void
}

// ─── NativeSendFundsLinkView ────────────────────────────────────────────────

export interface NativeSendFundsLinkViewProps extends ViewProps {
  visible: boolean
  step: "amount" | "sending" | "share"
  amount: string
  provingStage: string
  provingElapsed: number
  paylinkUrl: string
  createdTimestamp: string
  errorMessage: string
  onBack?: () => void
  onSendTap?: (event: {
    nativeEvent: {
      amount: string
      expirationDays: number
      protectionEnabled: boolean
      validationType: string
      validationValue: string
    }
  }) => void
  onCopyLink?: () => void
  onShareLink?: () => void
  onCancelPaylink?: () => void
  onDone?: () => void
}

// ─── NativeClaimPaylinkView ──────────────────────────────────────────────────

export interface NativeClaimPaylinkViewProps extends ViewProps {
  visible: boolean
  step: "input" | "claiming" | "success" | "error"
  parsedAmount: string
  parsedType: string
  provingStage: string
  provingElapsed: number
  errorMessage: string
  onBack?: () => void
  onUrlPasted?: (event: { nativeEvent: { url: string } }) => void
  onClaimDirect?: () => void
  onClaimWithApple?: () => void
  onClaimWithGoogle?: () => void
  onDone?: () => void
  onRetry?: () => void
}

// ─── NativeActivityView ─────────────────────────────────────────────────────

export interface NativeActivityViewProps extends ViewProps {
  transactions: string
  onBack?: () => void
  onTransactionTap?: (event: { nativeEvent: { id: string } }) => void
}

// ─── Platform-specific view resolution ───────────────────────────────────────

const Fallback = (props: ViewProps) => React.createElement(View, props)

function resolveViews() {
  if (Platform.OS === "ios") {
    return {
      home: requireNativeViewManager<NativeHomeViewProps>(
        "NativeHome",
      ) as React.ComponentType<NativeHomeViewProps>,
      tabBar: requireNativeViewManager<NativeTabBarViewProps>(
        "NativeTabBar",
      ) as React.ComponentType<NativeTabBarViewProps>,
      addFundsSheet: requireNativeViewManager<NativeAddFundsSheetViewProps>(
        "NativeAddFundsSheet",
      ) as React.ComponentType<NativeAddFundsSheetViewProps>,
      newPayment: requireNativeViewManager<NativeNewPaymentViewProps>(
        "NativeNewPayment",
      ) as React.ComponentType<NativeNewPaymentViewProps>,
      sendFundsContact: requireNativeViewManager<NativeSendFundsContactViewProps>(
        "NativeSendFundsContact",
      ) as React.ComponentType<NativeSendFundsContactViewProps>,
      accountCreation: requireNativeViewManager<NativeAccountCreationViewProps>(
        "NativeAccountCreation",
      ) as React.ComponentType<NativeAccountCreationViewProps>,
      contactPaymentHistory: requireNativeViewManager<NativeContactPaymentHistoryViewProps>(
        "NativeContactPaymentHistory",
      ) as React.ComponentType<NativeContactPaymentHistoryViewProps>,
      activity: requireNativeViewManager<NativeActivityViewProps>(
        "NativeActivity",
      ) as React.ComponentType<NativeActivityViewProps>,
      onboarding: requireNativeViewManager<NativeOnboardingViewProps>(
        "NativeOnboarding",
      ) as React.ComponentType<NativeOnboardingViewProps>,
      profile: requireNativeViewManager<NativeProfileViewProps>(
        "NativeProfile",
      ) as React.ComponentType<NativeProfileViewProps>,
      sendFundsLink: requireNativeViewManager<NativeSendFundsLinkViewProps>(
        "NativeSendFundsLink",
      ) as React.ComponentType<NativeSendFundsLinkViewProps>,
      claimPaylink: requireNativeViewManager<NativeClaimPaylinkViewProps>(
        "NativeClaimPaylink",
      ) as React.ComponentType<NativeClaimPaylinkViewProps>,
    }
  }
  return {
    home: Fallback as React.ComponentType<NativeHomeViewProps>,
    tabBar: Fallback as React.ComponentType<NativeTabBarViewProps>,
    addFundsSheet: Fallback as React.ComponentType<NativeAddFundsSheetViewProps>,
    newPayment: Fallback as React.ComponentType<NativeNewPaymentViewProps>,
    sendFundsContact: Fallback as React.ComponentType<NativeSendFundsContactViewProps>,
    accountCreation: Fallback as React.ComponentType<NativeAccountCreationViewProps>,
    contactPaymentHistory: Fallback as React.ComponentType<NativeContactPaymentHistoryViewProps>,
    activity: Fallback as React.ComponentType<NativeActivityViewProps>,
    onboarding: Fallback as React.ComponentType<NativeOnboardingViewProps>,
    profile: Fallback as React.ComponentType<NativeProfileViewProps>,
    sendFundsLink: Fallback as React.ComponentType<NativeSendFundsLinkViewProps>,
    claimPaylink: Fallback as React.ComponentType<NativeClaimPaylinkViewProps>,
  }
}

const views = resolveViews()

export const NativeHomeView = views.home
export const NativeTabBarView = views.tabBar
export const NativeAddFundsSheetView = views.addFundsSheet
export const NativeNewPaymentView = views.newPayment
export const NativeSendFundsContactView = views.sendFundsContact
export const NativeAccountCreationView = views.accountCreation
export const NativeContactPaymentHistoryView = views.contactPaymentHistory
export const NativeActivityView = views.activity
export const NativeOnboardingView = views.onboarding
export const NativeProfileView = views.profile
export const NativeSendFundsLinkView = views.sendFundsLink
export const NativeClaimPaylinkView = views.claimPaylink
