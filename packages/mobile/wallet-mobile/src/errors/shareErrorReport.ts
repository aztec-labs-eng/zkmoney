import { Share } from "react-native"
import Constants from "expo-constants"
import { NETWORK } from "../config"
import type { ErrorModalPayload } from "./errorModal"

/** Pre-fills a plain-text diagnostic report into the system share sheet. */
export async function shareErrorReport(payload: ErrorModalPayload): Promise<void> {
  const lines = [
    "zk.money error report",
    `Title: ${payload.title}`,
    `Message: ${payload.message}`,
    payload.detail ? `Detail: ${payload.detail}` : null,
    payload.context ? `Context: ${payload.context}` : null,
    `Time: ${new Date().toISOString()}`,
    `App version: ${Constants.expoConfig?.version ?? "unknown"}`,
    `Network: ${NETWORK}`,
  ].filter((line): line is string => line !== null)
  await Share.share({ message: lines.join("\n") })
}
