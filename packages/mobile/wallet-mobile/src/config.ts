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

// Bridge EXPO_PUBLIC_ env vars to non-prefixed names for SDK consumption
export const GOOGLE_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID ?? ""
export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? ""
export const EMAIL_REGISTRY_URL = process.env.EXPO_PUBLIC_EMAIL_REGISTRY_URL ?? ""
export const PAYLINK_STORAGE_URL = process.env.EXPO_PUBLIC_PAYLINK_STORAGE_URL ?? ""
export const ADDRESS_REGISTRY_URL = process.env.EXPO_PUBLIC_ADDRESS_REGISTRY_URL ?? ""

// Set on process.env so SDK constants pick them up
if (GOOGLE_CLIENT_ID) process.env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID
if (EMAIL_REGISTRY_URL) process.env.EMAIL_REGISTRY_URL = EMAIL_REGISTRY_URL
if (PAYLINK_STORAGE_URL) process.env.PAYLINK_STORAGE_URL = PAYLINK_STORAGE_URL
if (ADDRESS_REGISTRY_URL) process.env.ADDRESS_REGISTRY_URL = ADDRESS_REGISTRY_URL
