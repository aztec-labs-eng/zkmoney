import {
  AZTEC_NODE_URL,
  L1_RPC_URL as CORE_L1_RPC_URL,
  Network,
  TESTNET_NODE_URL,
  readTimingBenchFlag,
} from "@obsidion/sdk"
import * as Device from "expo-device"
import Constants from "expo-constants"
import type { OpenExternalUrlKind, SecurityLevel } from "./profile/types"

export const IS_TEST_ACCOUNT = process.env.EXPO_PUBLIC_IS_TEST_ACCOUNT === "true"

// Defense-in-depth: refuse to run a release binary that ships with
// `EXPO_PUBLIC_IS_TEST_ACCOUNT=true`. `EXPO_PUBLIC_*` vars are inlined
// at Metro bundle time, so `.env` (which currently hardcodes
// `=true` for local Maestro / on-device test runs) could be carried
// into a release bundle if the EAS profile doesn't override it. The
// test path uses ECDSA K256 (plain AsyncStorage) and
// `TestModeAsyncStorageMasterKeyVault` (plain AsyncStorage) instead of
// the production WebAuthn + Keychain path — that is appropriate for
// test mode but unsafe in release. Crash loudly at module load so the
// failure is visible in TestFlight/App Store crash logs rather than a
// silently-wrong-behavior shipping. See
// docs/plans/2026-05-07-002-feat-async-storage-msk-vault-test-mode-plan.md
// for rationale.
if (IS_TEST_ACCOUNT && !__DEV__) {
  throw new Error(
    "EXPO_PUBLIC_IS_TEST_ACCOUNT=true must not ship in a release build. " +
      "Set the EAS production profile to override it, then rebuild. " +
      "See docs/plans/2026-05-07-002-feat-async-storage-msk-vault-test-mode-plan.md.",
  )
}

// Production-safety WARNING for the time-perf benchmark (docs/plans/2026-06-03-001).
// The benchmark must run in a Release build (Debug proving is unrepresentative),
// so `__DEV__` can't gate it. Unlike the IS_TEST_ACCOUNT guard above — which
// HARD-crashes because test mode weakens crypto (a security risk) — the timing
// flag is benign: the artifact is scalar-only (no PII), the only cost is span
// overhead + a file write. So this is a loud WARN, not a crash: it never blocks
// a local Release benchmark, but flags the case where the flag is active in a
// Release build that didn't mark itself a benchmark build (EAS
// `extra.BENCHMARK_BUILD=true`, or `EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD=true`).
// Real prod-safety is the flag never being in committed `.env`.
const IS_BENCHMARK_BUILD =
  Constants.expoConfig?.extra?.BENCHMARK_BUILD === "true" ||
  process.env.EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD === "true"
if (!__DEV__ && readTimingBenchFlag() && !IS_BENCHMARK_BUILD) {
  console.warn(
    "[TxTimingBenchmark] EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true is active in a Release build " +
      "that is not marked a benchmark build. The benchmark will run (per-tx overhead + report " +
      "files). This must NOT be a production/store build — unset the flag before shipping. " +
      "See docs/plans/2026-06-03-001-feat-ondevice-time-benchmark-plan.md.",
  )
}

export const IS_SIMULATOR = !Device.isDevice

/**
 * When true, the wallet skips the App Attest / ZK Sponsor enrollment flow
 * and uses Obsidion's simple sponsorFPC (`fee_entrypoint_private`) as the
 * default fee payer — same path the simulator takes. Useful for testing
 * the send pipeline on a physical device without grinding through the
 * App Attest circuit at boot or hitting the daily SponsorZk rate limit.
 *
 * Implicitly true on the simulator (App Attest doesn't work there at all).
 * Set `EXPO_PUBLIC_USE_SPONSOR_FPC=true` in `.env` to enable on device.
 */
export const USE_SPONSOR_FPC =
  IS_SIMULATOR || process.env.EXPO_PUBLIC_USE_SPONSOR_FPC === "true"

export const NETWORK = process.env.EXPO_PUBLIC_NETWORK ?? Network.TESTNET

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
// External Sepolia USDC faucet website (packages/web-faucet). Not a dev-machine
// URL, so no toDeviceUrl. Bundled default points at the live Vercel deploy;
// override via EXPO_PUBLIC_FAUCET_URL, or set to "" to hide the in-app "Dev
// faucet" row (see AddFundsSheetNative).
export const FAUCET_URL =
  process.env.EXPO_PUBLIC_FAUCET_URL ?? "https://obsidion-faucet.vercel.app"
/**
 * Enclave HTTP proxy endpoint that hosts the TEE signer. When set together
 * with `L1_RPC_URL`, the asset-context background-connects to this URL and
 * fans the resulting `TeeSigner` into TokenService + PaylinkService (see
 * `useAsset` / `usePaylink` in `@obsidion/front-core`). Leave unset on
 * sandbox where signing is mocked / not required.
 *
 * Production-ish testnet value (oxide v4.current): `http://54.235.34.228:8080/rpc`.
 * Treat as bundle-inlined `EXPO_PUBLIC_*` content per the existing pattern;
 * the URL is the oxide-published proxy address and is not secret.
 *
 * Piped through `toDeviceUrl` so a developer running a local enclave/proxy
 * (`http://localhost:8080/rpc`) on the dev machine reaches it from a
 * physical device via the LAN-IP rewrite. The remote EC2 URL is unaffected
 * by the rewrite (it only matches `localhost`).
 */
export const TEE_ENCLAVE_HTTP_URL = toDeviceUrl(
  process.env.EXPO_PUBLIC_TEE_ENCLAVE_HTTP_URL ?? "",
)

// Mac receiver for the on-device tx-timing benchmark
// (scripts/benchmark-receiver.mjs). Set
// EXPO_PUBLIC_OBSIDION_BENCHMARK_POST_URL=http://localhost:7331 and it resolves
// to the dev machine's LAN IP on a physical device via the same DEV_MACHINE_IP
// rewrite as the backend URLs above — one source of truth, no second IP to
// keep in sync. Empty (the default) → the recorder falls back to an on-device
// file. See docs/plans/2026-06-03-001-feat-ondevice-time-benchmark-plan.md.
export const BENCHMARK_POST_URL = toDeviceUrl(
  process.env.EXPO_PUBLIC_OBSIDION_BENCHMARK_POST_URL ?? "",
)

// XMTP identity is served from ens-gateway after the consolidation.
// No separate XMTP_REGISTRY_URL remains.

/** Active rollup id used when resolving tags to L2 addresses. */
export const ROLLUP_ID = process.env.EXPO_PUBLIC_ROLLUP_ID ?? ""

// Shared-secret header for the dev tier's CloudFront edge gate on
// relayer.<dev_zone>. The edge 401s any request lacking this header; see
// iac/envs/dev/main.tf (origin_selector function). Collapses to {} when
// no secret is set, so local sandbox / unauthenticated relayers don't
// accidentally send an empty "X-Obsidion-Client" the edge would reject.
const RELAYER_CLIENT_SECRET = process.env.EXPO_PUBLIC_RELAYER_CLIENT_SECRET ?? ""
export const RELAYER_HEADERS: Record<string, string> = RELAYER_CLIENT_SECRET
  ? { "X-Obsidion-Client": RELAYER_CLIENT_SECRET }
  : {}

export const NODE_URL = toDeviceUrl(
  NETWORK === Network.SANDBOX
    ? process.env.EXPO_PUBLIC_NODE_URL_SANDBOX ?? AZTEC_NODE_URL
    : process.env.EXPO_PUBLIC_NODE_URL_TESTNET ?? TESTNET_NODE_URL,
)
export const L1_RPC_URL = toDeviceUrl(
  NETWORK === Network.SANDBOX
    ? process.env.EXPO_PUBLIC_L1_RPC_URL_SANDBOX ?? CORE_L1_RPC_URL.LOCAL
    : process.env.EXPO_PUBLIC_L1_RPC_URL_TESTNET ?? "",
)

// Set on process.env so SDK constants pick them up
if (EMAIL_REGISTRY_URL) process.env.EMAIL_REGISTRY_URL = EMAIL_REGISTRY_URL
if (PAYLINK_STORAGE_URL) process.env.PAYLINK_STORAGE_URL = PAYLINK_STORAGE_URL
if (ADDRESS_REGISTRY_URL) process.env.ADDRESS_REGISTRY_URL = ADDRESS_REGISTRY_URL

// ─── Profile tab ────────────────────────────────────────────────────────────

/**
 * Dev-only compile-time default for the Profile security meter. Set to a
 * non-null value here only for local QA / design review. The 3 meter states
 * for design parity are captured via SwiftUI `#Preview` macros — NOT via this
 * constant — so leaving it `null` is the right default for all builds.
 */
export const DEMO_SECURITY_LEVEL_DEFAULT: SecurityLevel | null = null

export const PROFILE_REFERRAL = {
  enabled: true,
  amountLabel: "$50",
  perInviteLabel: "$5",
} as const

export const PROFILE_EXTERNAL_URLS: Record<OpenExternalUrlKind, string> = {
  twitter: "https://twitter.com/obsidionlabs",
  "app-store": "https://apps.apple.com/app/obsidion",
  support: "https://obsidion.xyz/support",
  "report-bug": "https://github.com/obsidionlabs/obsidion-wallet/issues",
  "suggest-feature": "https://obsidion.xyz/feedback",
  about: "https://obsidion.xyz/about",
}
