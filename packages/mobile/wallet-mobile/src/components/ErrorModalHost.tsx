import React, { useEffect, useRef, useState } from "react"
import { StyleSheet } from "react-native"
import { NativeErrorModalView } from "../../modules/native-ui"
import { subscribeErrorModal, type ErrorModalPayload } from "../errors/errorModal"
import { shareErrorReport } from "../errors/shareErrorReport"

/**
 * Global mount for the unified error/info modal. Lives at the root (over every
 * tab); any catch block surfaces it via `showErrorModal()`.
 *
 * The native view is always mounted (`StyleSheet.absoluteFill` with
 * `pointerEvents` gated by the active payload).
 */
export function ErrorModalHost() {
  const [payload, setPayload] = useState<ErrorModalPayload | null>(null)
  // Errors arriving while one is visible queue behind it (Alert.alert
  // semantics) instead of replacing a message the user is reading.
  const queueRef = useRef<ErrorModalPayload[]>([])
  useEffect(
    () =>
      subscribeErrorModal((next) => {
        if (next === null) {
          setPayload(queueRef.current.shift() ?? null)
          return
        }
        setPayload((current) => {
          if (current) {
            if (queueRef.current.length < 3) queueRef.current.push(next)
            return current
          }
          return next
        })
      }),
    [],
  )

  return (
    <NativeErrorModalView
      style={[StyleSheet.absoluteFill, { zIndex: 100 }]}
      pointerEvents={payload ? "auto" : "none"}
      visible={!!payload}
      title={payload?.title ?? ""}
      message={payload?.message ?? ""}
      detail={payload?.detail ?? ""}
      showReport={payload?.showReport ?? false}
      onDismiss={() => setPayload(queueRef.current.shift() ?? null)}
      onReport={() => {
        if (payload) void shareErrorReport(payload)
      }}
    />
  )
}
