/**
 * Single global mount for the transaction toast. Rendered as a sibling to the
 * tab `<Stack>` in the root layout so it floats over every tab and survives the
 * post-hand-off navigation. Non-interactive (`pointerEvents="none"`) — the toast
 * never blocks touches and does not hide the tab bar.
 */

import React from "react"
import { StyleSheet } from "react-native"

import { NativeTransactionToastView } from "../../modules/native-ui"
import { useTransactionToast } from "./TransactionToastProvider"

export function TransactionToastMount() {
  const { active } = useTransactionToast()
  if (!active) return null
  return (
    <NativeTransactionToastView
      key={active.nonce}
      style={[StyleSheet.absoluteFill, { zIndex: 60 }]}
      pointerEvents="none"
      visible
      status={active.status}
      message={active.message}
    />
  )
}
