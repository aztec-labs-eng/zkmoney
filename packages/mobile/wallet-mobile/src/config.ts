import * as Device from "expo-device"

export const IS_TEST_ACCOUNT = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT === "true"

export const IS_SIMULATOR = !Device.isDevice

export const ENS_GATEWAY_URL = process.env.EXPO_PUBLIC_ENS_GATEWAY_URL ?? "http://localhost:5030"

export const NETWORK = (process.env.EXPO_PUBLIC_NETWORK ?? "testnet") as
  | "testnet"
  | "sandbox"
  | "mainnet"

export const USE_HARDCODED_ARTIFACT = process.env.EXPO_PUBLIC_USE_HARDCODED_ARTIFACT !== "false"

export const USE_LOCAL_ARTIFACT_FOR_TOKEN =
  process.env.EXPO_PUBLIC_USE_LOCAL_ARTIFACT_FOR_TOKEN !== "false"
