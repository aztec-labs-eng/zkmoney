import { TESTNET_NODE_URL } from "@obsidion/sdk"
import * as Device from "expo-device"

export const IS_TEST_ACCOUNT = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT === "true"

export const IS_SIMULATOR = !Device.isDevice

export const NETWORK = (process.env.EXPO_PUBLIC_NETWORK ?? "testnet") as
  | "testnet"
  | "sandbox"
  | "mainnet"

export const USE_HARDCODED_ARTIFACT = process.env.EXPO_PUBLIC_USE_HARDCODED_ARTIFACT !== "false"
export const USE_LOCAL_ARTIFACT_FOR_TOKEN =
  process.env.EXPO_PUBLIC_USE_LOCAL_ARTIFACT_FOR_TOKEN !== "false"

// On physical device, replace localhost with the dev machine's LAN IP
const DEV_MACHINE_IP = process.env.EXPO_PUBLIC_DEV_MACHINE_IP ?? ""
const toDeviceUrl = (url: string) =>
  !IS_SIMULATOR && DEV_MACHINE_IP ? url.replace("localhost", DEV_MACHINE_IP) : url

// Bridge EXPO_PUBLIC_ env vars to non-prefixed names for SDK consumption
export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? ""
export const EMAIL_REGISTRY_URL = toDeviceUrl(process.env.EXPO_PUBLIC_EMAIL_REGISTRY_URL ?? "")
export const PAYLINK_STORAGE_URL = toDeviceUrl(process.env.EXPO_PUBLIC_PAYLINK_STORAGE_URL ?? "")
export const ADDRESS_REGISTRY_URL = toDeviceUrl(process.env.EXPO_PUBLIC_ADDRESS_REGISTRY_URL ?? "")
export const ENS_GATEWAY_URL = toDeviceUrl(process.env.EXPO_PUBLIC_ENS_GATEWAY_URL ?? "")
export const RELAYER_URL = toDeviceUrl(process.env.EXPO_PUBLIC_RELAYER_URL ?? "")
export const QUOTE_BACKEND_URL = toDeviceUrl(process.env.EXPO_PUBLIC_QUOTE_BACKEND_URL ?? "")
export const SENDER_DISCOVERY_URL = toDeviceUrl(
  process.env.EXPO_PUBLIC_SENDER_DISCOVERY_URL ?? "http://localhost:5050",
)

// XMTP identity is served from ens-gateway after the consolidation
// (docs/plans/2026-04-20-005-feat-xmtp-identity-consolidation-plan.md).
// No separate XMTP_REGISTRY_URL remains.

/** Active rollup id used when resolving tags to L2 addresses. */
export const ROLLUP_ID = process.env.EXPO_PUBLIC_ROLLUP_ID ?? ""

export const NODE_URL = toDeviceUrl(
  NETWORK === "sandbox"
    ? (process.env.EXPO_PUBLIC_NODE_URL_SANDBOX ?? "http://localhost:8080")
    : (process.env.EXPO_PUBLIC_NODE_URL_TESTNET ?? TESTNET_NODE_URL),
)
export const L1_RPC_URL = toDeviceUrl(
  NETWORK === "sandbox"
    ? (process.env.EXPO_PUBLIC_L1_RPC_URL_SANDBOX ?? "http://localhost:8545")
    : (process.env.EXPO_PUBLIC_L1_RPC_URL_TESTNET ?? ""),
)

// Set on process.env so SDK constants pick them up
if (EMAIL_REGISTRY_URL) process.env.EMAIL_REGISTRY_URL = EMAIL_REGISTRY_URL
if (PAYLINK_STORAGE_URL) process.env.PAYLINK_STORAGE_URL = PAYLINK_STORAGE_URL
if (ADDRESS_REGISTRY_URL) process.env.ADDRESS_REGISTRY_URL = ADDRESS_REGISTRY_URL
