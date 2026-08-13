import {
  AZTEC_NODE_URL,
  L1_RPC_URL as CORE_L1_RPC_URL,
  Network,
  SERVICE_PORTS,
  TESTNET_NODE_URL,
  resolveOxideEnvProfile,
  readTimingBenchFlag,
} from "@obsidion/sdk"
// Direct-core import (not via the @obsidion/sdk barrel): config.releaseMode.test
// mocks @obsidion/sdk, so pulling the dev profile straight from the unmocked
// leaf keeps the test from having to extend that mock. Established mobile
// pattern (see appAttestCircuit.ts, paymentsChat.ts).
import {
  GENERATIONS,
  OXIDE_DEV_ENV_PROFILE,
  OXIDE_ENV_PROFILES,
  OXIDE_VERSION_ALLOWLIST,
} from "@obsidion/core/constants"
import type { OxideEnvProfile } from "@obsidion/core/types"
import * as Device from "expo-device"
import Constants from "expo-constants"
import type { OpenExternalUrlKind, SecurityLevel } from "./profile/types"
import { logger } from "@/utils/logger"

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

// Production-safety alarm for the time-perf benchmark (docs/plans/2026-06-03-001).
// The benchmark must run in a Release build (Debug proving is unrepresentative),
// so `__DEV__` can't gate it. Unlike the IS_TEST_ACCOUNT guard above — which
// HARD-crashes because test mode weakens crypto (a security risk) — the timing
// flag is benign: the artifact is scalar-only (no PII), the only cost is span
// overhead + a file write. So this is a loud `logger.error`, not a crash — error is
// the one level Release builds neither silence nor strip, and this alarm exists
// precisely for Release builds: it never blocks
// a local Release benchmark, but flags the case where the flag is active in a
// Release build that didn't mark itself a benchmark build (EAS
// `extra.BENCHMARK_BUILD=true`, or `EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD=true`).
// Real prod-safety is the flag never being in committed `.env`.
const IS_BENCHMARK_BUILD =
  Constants.expoConfig?.extra?.BENCHMARK_BUILD === "true" ||
  process.env.EXPO_PUBLIC_OBSIDION_BENCHMARK_BUILD === "true"
if (!__DEV__ && readTimingBenchFlag() && !IS_BENCHMARK_BUILD) {
  logger.error(
    "[TxTimingBenchmark] EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH=true is active in a Release build " +
      "that is not marked a benchmark build. The benchmark will run (per-tx overhead + report " +
      "files). This must NOT be a production/store build — unset the flag before shipping. " +
      "See docs/plans/2026-06-03-001-feat-ondevice-time-benchmark-plan.md.",
  )
}

export const IS_SIMULATOR = !Device.isDevice

// Dev-only short claim window (~5 min) for the paylink test-expiry option, so
// the creator expired-refund flow is exercisable without the 7-day minimum.
// See docs/plans/2026-06-22-002-feat-paylink-test-expiry-plan.md.
export const PAYLINK_TEST_EXPIRY_SECONDS = 300

// TEMPORARY: exposes the ~5-min test expiry option in RELEASE builds so the
// creator refund flow can be exercised on prod. Flip back to false (restoring
// the __DEV__-only gate) once the prod refund test is done.
export const FORCE_TEST_EXPIRY_OPTION = true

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
export const USE_SPONSOR_FPC = IS_SIMULATOR || process.env.EXPO_PUBLIC_USE_SPONSOR_FPC === "true"

// Normalize the free-form EXPO_PUBLIC_NETWORK once. Absent/empty → testnet (the
// historical default); an unknown explicit value throws rather than silently
// resolving to bogus/testnet config, so a typo'd "mainnet" can't ship a
// mainnet-intended binary pointed at testnet.
function resolveNetwork(raw: string | undefined): Network {
  if (!raw) return Network.TESTNET
  if ((Object.values(Network) as string[]).includes(raw)) return raw as Network
  throw new Error(
    `EXPO_PUBLIC_NETWORK="${raw}" is not a valid network ` +
      `(expected ${Object.values(Network).join(", ")}). Failing fast so a typo cannot ` +
      `silently ship a misconfigured binary.`,
  )
}
export const NETWORK: Network = resolveNetwork(process.env.EXPO_PUBLIC_NETWORK)

// Build-time gate for the mainnet network entry (R9). A STATIC EXPO_PUBLIC_*
// read so Metro inlines it; default off, so testnet/sandbox builds never
// surface or persist a mainnet network. The mainnet-pointer build sets it true.
export const ENABLE_MAINNET = process.env.EXPO_PUBLIC_ENABLE_MAINNET === "true"

export const USE_HARDCODED_ARTIFACT = process.env.EXPO_PUBLIC_USE_HARDCODED_ARTIFACT !== "false"

// On physical device, replace localhost with the dev machine's LAN IP. Exported so callers that
// consume a URL not sourced from env — e.g. the resolver gateway URL viem reads from the Registry's
// on-chain CCIP `OffchainLookup` — can apply the same rewrite before the phone dials localhost (itself).
export const DEV_MACHINE_IP = process.env.EXPO_PUBLIC_DEV_MACHINE_IP ?? ""
export const toDeviceUrl = (url: string) =>
  !IS_SIMULATOR && DEV_MACHINE_IP ? url.replace("localhost", DEV_MACHINE_IP) : url

// ─── Config-profile bridge ──────────────────────────────────────────────────
// A set profile URL boots the app from a config profile; unset boots from the address registry.
// Static EXPO_PUBLIC_ reads, so Metro inlines them and the mode is known at module load — that is
// what lets the release guards below stay registry-only and lets the oxide resolver stop demanding
// env values a profile version supplies. The expected id is inert on its own, so unsetting the URL is
// the whole revert. Boot itself lives in src/boot/profileBoot.ts.
export const CONFIG_PROFILE_URL = toDeviceUrl(process.env.EXPO_PUBLIC_CONFIG_PROFILE_URL ?? "")
export const CONFIG_EXPECTED_PROFILE_ID = process.env.EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID ?? ""
export const PROFILE_MODE = CONFIG_PROFILE_URL !== ""

// Canonical generation's band (GENERATIONS[].{nodeUrl,services}): sandbox node + service URLs
// default from the manifest so a cutover flip reroutes the app without env edits. Env overrides
// still win.
const GEN_CANONICAL =
  NETWORK === Network.SANDBOX ? GENERATIONS.find((g) => g.status === "canonical") : undefined
const GEN_SERVICES: { addressRegistry?: string; accountService?: string } =
  GEN_CANONICAL?.services ?? {}

// Bridge EXPO_PUBLIC_ env vars to non-prefixed names for SDK consumption
export const GOOGLE_IOS_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? ""
// Sandbox default is filled in HERE (not left to ContractService's
// undefined→localhost fallback) so it goes through toDeviceUrl(): on a
// physical device with EXPO_PUBLIC_DEV_MACHINE_IP set, "localhost" must be
// rewritten to the dev machine — ContractService's own default would point
// the phone at itself. Testnet leaves "" so the SDK default registry applies.
export const ADDRESS_REGISTRY_URL = toDeviceUrl(
  (process.env.EXPO_PUBLIC_ADDRESS_REGISTRY_URL ?? "") ||
    (NETWORK === Network.SANDBOX
      ? `${
          GEN_SERVICES.addressRegistry ?? `http://localhost:${SERVICE_PORTS.addressRegistry}`
        }/addresses`
      : ""),
)
// Obsidion's productionized account-service (a1 gasless onboarding: bundler +
// paymaster-signer + domain-signer). OUR service at OUR URL — never the
// manifest's `accountServiceUrl` (oxide's reference service). HTTPS-guarded in
// release below like the other backend URLs.
export const ACCOUNT_SERVICE_URL = toDeviceUrl(
  process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_URL || (GEN_SERVICES.accountService ?? ""),
)
export const ACCOUNT_SERVICE_TEST_MODE =
  process.env.EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE === "true"
// External Sepolia USDC faucet website (packages/web-faucet). Not a dev-machine
// URL, so no toDeviceUrl. Bundled default points at the live Vercel deploy;
// override via EXPO_PUBLIC_FAUCET_URL. The in-app "Dev faucet" row was removed
// in the Receive-funds redesign; this export is still consumed by the
// release-build HTTPS guard (`nonEnclaveOutbound` below).
export const FAUCET_URL = process.env.EXPO_PUBLIC_FAUCET_URL ?? "https://obsidion-faucet.vercel.app"

// External waitlist signup, opened from the onboarding "Join waitlist" button
// (shown to users without an X-handle-claimed usertag). TODO: point at the real
// waitlist URL once it exists; override via EXPO_PUBLIC_WAITLIST_URL.
export const WAITLIST_URL = process.env.EXPO_PUBLIC_WAITLIST_URL ?? "https://zk.money"

// The TEE enclave URL is intentionally NOT config: the enclave IP rolls on
// every oxide redeploy, so a bundle-inlined value goes stale by design. It is
// resolved at runtime from oxide's env-registry manifest (one atomic tuple
// with the portal address) via ContractService.getOxideClient() — see
// `useAsset` in @obsidion/front-core and OXIDE_ENV_PROFILES in
// @obsidion/core/constants.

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

/** Active rollup id used when resolving tags to L2 addresses. */
export const ROLLUP_ID = process.env.EXPO_PUBLIC_ROLLUP_ID ?? ""

// Per-network node + L1-RPC pointers. Static EXPO_PUBLIC_* reads (Metro inlines
// only static member access), so each network's var is named literally. Mainnet
// node URL defaults empty — the arm exists; the value is filled by the mainnet
// build profile and asserted non-empty in the release guard below. Sandbox falls
// back to the generation manifest's canonical node before the constants default.
const NODE_URL_BY_NETWORK: Record<Network, string> = {
  [Network.SANDBOX]:
    process.env.EXPO_PUBLIC_NODE_URL_SANDBOX || GEN_CANONICAL?.nodeUrl || AZTEC_NODE_URL,
  [Network.TESTNET]: process.env.EXPO_PUBLIC_NODE_URL_TESTNET ?? TESTNET_NODE_URL,
  [Network.MAINNET]: process.env.EXPO_PUBLIC_NODE_URL_MAINNET ?? "",
}
const L1_RPC_URL_BY_NETWORK: Record<Network, string> = {
  [Network.SANDBOX]: process.env.EXPO_PUBLIC_L1_RPC_URL_SANDBOX ?? CORE_L1_RPC_URL.LOCAL,
  [Network.TESTNET]: process.env.EXPO_PUBLIC_L1_RPC_URL_TESTNET ?? "",
  [Network.MAINNET]: process.env.EXPO_PUBLIC_L1_RPC_URL_MAINNET ?? CORE_L1_RPC_URL.MAINNET,
}
export const NODE_URL = toDeviceUrl(NODE_URL_BY_NETWORK[NETWORK])
export const L1_RPC_URL = toDeviceUrl(L1_RPC_URL_BY_NETWORK[NETWORK])

/**
 * Whether this network's node URL was set by hand. `NODE_URL` folds the baked default in, so it
 * cannot carry the difference — and a profile version may only supply the node URL where nobody chose
 * one, the same precedence every other override has.
 */
export const NODE_URL_EXPLICIT = !!{
  [Network.SANDBOX]: process.env.EXPO_PUBLIC_NODE_URL_SANDBOX,
  [Network.TESTNET]: process.env.EXPO_PUBLIC_NODE_URL_TESTNET,
  [Network.MAINNET]: process.env.EXPO_PUBLIC_NODE_URL_MAINNET,
}[NETWORK]

// Set on process.env so SDK constants pick them up
if (ADDRESS_REGISTRY_URL) process.env.ADDRESS_REGISTRY_URL = ADDRESS_REGISTRY_URL

// ─── Release guards (mirrors the IS_TEST_ACCOUNT pattern above) ─────────────

// Resolve the oxide manifest profile through the SAME helper ContractService
// uses at runtime, so these guards inspect the exact manifest the app will
// fetch rather than re-deriving it from constants.

// ─── Oxide env selector (dev | staging | local) ─────────────────────────────
// EXPO_PUBLIC_OXIDE_ENV picks the oxide manifest without a source edit: `staging`
// (the default) is the shipped manifest; `dev` points at oxide's live v4
// deployment (dev.json), and `local`/`sandbox` points at a locally-served
// schema-v2 sandbox manifest. The selected profile is the `override` arg to BOTH
// resolveOxideEnvProfile here (so the guards inspect the selected URL) AND
// ContractService at runtime (set on `contractServiceOptions.oxideEnvProfile` in
// app/_layout.tsx) — one exported value, so the guard and the runtime fetch can
// never diverge (origin D3). For `staging`/unset the profile is the shipped
// per-network manifest
// (OXIDE_ENV_PROFILES[network]) — the same value the default resolution would
// pick, now materialized eagerly so the exported profile is always concrete.
//
// EXPO_PUBLIC_OXIDE_VERSION optionally re-pins the stream. Only the two
// parity-verified lineages are allowed — v5 (canonical band) and v4 (frozen
// band / dev.json): other streams the remote manifest exposes (v4new / mitch-*
// / vtest) would resolve bytecode the app's class IDs don't match.
const OXIDE_ENV_SELECTOR = process.env.EXPO_PUBLIC_OXIDE_ENV ?? "staging"
/**
 * Whether the pointer was picked by hand. `OXIDE_ENV_OVERRIDE` is always concrete, so it cannot
 * carry the difference — and profile mode needs it: the version's pointer applies only where nothing
 * was chosen deliberately.
 *
 * The mainnet pointer vars deliberately do NOT count. They are required on mainnet for the frozen
 * exit, and treating that as a deliberate canonical choice would install the frozen stream over the
 * version the wallet actually booted. The version still cannot supply its own same-sha pin — the boot
 * gate holds it to the baked pair instead.
 */
export const OXIDE_ENV_EXPLICIT = !!(
  process.env.EXPO_PUBLIC_OXIDE_ENV || process.env.EXPO_PUBLIC_OXIDE_VERSION
)
if (
  OXIDE_ENV_SELECTOR !== "dev" &&
  OXIDE_ENV_SELECTOR !== "staging" &&
  OXIDE_ENV_SELECTOR !== "local" &&
  OXIDE_ENV_SELECTOR !== "sandbox"
) {
  throw new Error(
    `EXPO_PUBLIC_OXIDE_ENV=${OXIDE_ENV_SELECTOR} is not a valid oxide env selector ` +
      `(expected "dev", "staging", "local", or "sandbox"). Failing fast so a typo ` +
      `cannot silently resolve staging during a dev smoke.`,
  )
}
const localOxideManifestUrl = toDeviceUrl(
  process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL ||
    `${
      GEN_SERVICES.addressRegistry ?? `http://localhost:${SERVICE_PORTS.addressRegistry}`
    }/oxide/sandbox.json`,
)
// The oxide env profile is REQUIRED, not an optional dev override: registration
// and every tag resolution now run against oxide's Registry (the ens-gateway is
// gone), so a missing profile is a fatal misconfiguration rather than a
// silently-disabled feature. `dev` selects the live-v4 dev.json; `staging`/unset
// selects the shipped per-network manifest; `local`/`sandbox` selects the local
// manifest URL above. A network with no profile (mainnet unless explicitly
// overridden) has no Registry to reach, so we fail fast at load instead of
// booting into a state where the first tag operation throws.
//
// Profile mode is the exception: the version carries the pointer, so an environment
// that cannot produce one yields `undefined` here and the boot gate seeds the
// version's before the app tree mounts.
function resolveRequiredOxideEnvProfile(): OxideEnvProfile | undefined {
  if (OXIDE_ENV_SELECTOR === "dev") {
    return {
      ...OXIDE_DEV_ENV_PROFILE,
      version: process.env.EXPO_PUBLIC_OXIDE_VERSION || OXIDE_DEV_ENV_PROFILE.version,
    }
  }
  if (OXIDE_ENV_SELECTOR === "local" || OXIDE_ENV_SELECTOR === "sandbox") {
    // Canonical band's stack label is the versions.* key on that band's sandbox.json
    // (:8082 → v4 pre-cutover, :8182 → v5 post-cutover). Hardcoding "v4" after
    // cutover fetches :8182 and looks up versions.v4 → "no entry for pinned version".
    return {
      manifestUrl: localOxideManifestUrl,
      version: process.env.EXPO_PUBLIC_OXIDE_VERSION || GEN_CANONICAL?.stack || "v4",
      expectedGitSha: process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA || undefined,
    }
  }
  if (NETWORK === Network.MAINNET) {
    // Design B: the mainnet profile is env-supplied via static EXPO_PUBLIC reads
    // (so Metro inlines them), NOT a baked OXIDE_ENV_PROFILES constant. Version
    // defaults to the same-sha "v4" cut (already allowlisted). A mainnet build with
    // no manifest pointer must fail here rather than boot pointer-less;
    // manifest-incompatible is made fatal downstream (OxideEnvRegistryClient
    // prod-schema gate).
    const mainnetManifestUrl = process.env.EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET
    if (!mainnetManifestUrl) {
      // Required in profile mode too, and the frozen v4 exit is why: `frozenManifestUrl` reads this
      // baked pointer, no version can ever supply it (a profile moves the canonical version alone), and
      // its absence does not fail loudly — the exit falls back to the frozen generation's
      // `services.addressRegistry`, a staging host, and would resolve some other deployment's
      // enclave on a funds-recovery path.
      throw new Error(
        "EXPO_PUBLIC_NETWORK=mainnet requires EXPO_PUBLIC_OXIDE_MANIFEST_URL_MAINNET " +
          "(plus _EXPECTED_GIT_SHA_MAINNET). A mainnet build must not boot without an oxide " +
          "manifest pointer — the frozen v4 exit reads it even when a config profile supplies " +
          "the canonical version.",
      )
    }
    // The same-sha pin is a real-funds safety input, not an optional hint: the
    // prod manifest gate only checks the gitSha when one is supplied, so a
    // missing pin silently degrades mainnet validation to schema-only and would
    // accept a wrong deploy cut. Require it here (the sync writer requires it too).
    const mainnetExpectedGitSha = process.env.EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET
    if (!mainnetExpectedGitSha) {
      throw new Error(
        "EXPO_PUBLIC_NETWORK=mainnet requires EXPO_PUBLIC_OXIDE_EXPECTED_GIT_SHA_MAINNET — the " +
          "same-sha parity pin. Without it the mainnet manifest gate degrades to schema-only and " +
          "would accept a manifest from a different, incompatible deploy cut.",
      )
    }
    return {
      manifestUrl: toDeviceUrl(mainnetManifestUrl),
      version: process.env.EXPO_PUBLIC_OXIDE_VERSION_MAINNET || "v4",
      expectedGitSha: mainnetExpectedGitSha,
    }
  }
  const shipped = OXIDE_ENV_PROFILES[NETWORK as Network]
  if (!shipped) {
    // Profile mode: sandbox — and any other network with no shipped profile — takes the version's.
    if (PROFILE_MODE) return undefined
    throw new Error(
      `No oxide env profile is configured for network "${NETWORK}". Registration and tag ` +
        `resolution run entirely against oxide's Registry, so a profile is required. Use a ` +
        `network with a shipped profile (testnet) or set EXPO_PUBLIC_OXIDE_ENV=dev/local.`,
    )
  }
  // Band follows the same canonical-generation rule boot uses, so the manifest tuple (pool,
  // resolver, l2Token) can never disagree with the booted rollup. Per-band drift-WARN shas live
  // on the GENERATIONS entries; the shipped profile's own values are the last-resort fallback.
  const version =
    process.env.EXPO_PUBLIC_OXIDE_VERSION ||
    GENERATIONS.find((g) => g.status === "canonical")?.stack ||
    shipped.version
  const band = GENERATIONS.find((g) => g.stack === version)
  return { ...shipped, version, expectedGitSha: band?.expectedGitSha ?? shipped.expectedGitSha }
}
/** The env-selected pointer. `undefined` only in profile mode, where the version supplies one. */
export const OXIDE_ENV_OVERRIDE: OxideEnvProfile | undefined = resolveRequiredOxideEnvProfile()
if (OXIDE_ENV_OVERRIDE && !OXIDE_VERSION_ALLOWLIST.includes(OXIDE_ENV_OVERRIDE.version)) {
  throw new Error(
    `EXPO_PUBLIC_OXIDE_VERSION=${OXIDE_ENV_OVERRIDE.version} is not a parity-verified oxide stream. ` +
      `Only ${OXIDE_VERSION_ALLOWLIST.join(
        ", ",
      )} matches the pinned vendored artifacts; other streams ` +
      `(v4new / mitch-* / vtest) resolve a manifest whose deployed bytecode the app's class IDs ` +
      `do not match. Unset EXPO_PUBLIC_OXIDE_VERSION or pin a parity-verified stream.`,
  )
}

let activeOxideEnvProfile = OXIDE_ENV_OVERRIDE

/**
 * The one oxide manifest authority: ContractService's address overlay, the manifest-tuple loader,
 * Registry tag resolution, a1 onboarding and the migration's canonical side all read it here, so a
 * profile can never move one of them and leave the rest on another stack. Registry mode serves the
 * env-selected pointer; profile mode's boot gate seeds the version's before the app tree mounts.
 */
export function getOxideEnvProfile(): OxideEnvProfile {
  if (!activeOxideEnvProfile) {
    throw new Error(
      "No oxide manifest pointer is resolved. Registration and every tag resolution run against " +
        "oxide's Registry, so profile-mode boot must seed one before the app tree mounts.",
    )
  }
  return activeOxideEnvProfile
}

/** Boot-gate seam, mirroring `setL1Addresses`: profile mode installs the version's pointer here. */
export function setOxideEnvProfile(profile: OxideEnvProfile): void {
  activeOxideEnvProfile = profile
}

const oxideEnvProfile = resolveOxideEnvProfile(NETWORK as Network, OXIDE_ENV_OVERRIDE)

// Escape hatch for the dev.json guard below: local Release-mode device
// smokes against the dev tier are legitimate (Release is required for
// native proving performance), and they MUST run with __DEV__=false.
// Same carry-over caveat as IS_TEST_ACCOUNT above — this is inlined from
// `.env` at bundle time, so it must never be set in an EAS/release
// profile; it exists only for local smoke builds.
export const ALLOW_DEV_MANIFEST_IN_RELEASE =
  process.env.EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE === "true"

// dev.json is oxide's repurposable dev manifest and must NEVER ship in a
// released binary — when that env is torn down / re-pointed at anvil, every
// installed copy would silently start reading the wrong environment. Flip the
// OXIDE_ENV_PROFILES constant to staging.json at cutover; until then, release
// builds crash loudly here instead of shipping the time bomb.
if (
  !__DEV__ &&
  !ALLOW_DEV_MANIFEST_IN_RELEASE &&
  (oxideEnvProfile?.manifestUrl.includes("dev.json") ||
    oxideEnvProfile?.manifestUrl.includes("sandbox.json"))
) {
  throw new Error(
    `Release build resolves the oxide manifest to ${oxideEnvProfile.manifestUrl} — ` +
      "dev.json must never ship in a released binary, and local sandbox.json must not ship either. Pin staging.json in " +
      "OXIDE_ENV_PROFILES (@obsidion/core/constants) before building for release. " +
      "For a LOCAL Release-mode device smoke against the dev tier or sandbox, set " +
      "EXPO_PUBLIC_ALLOW_DEV_MANIFEST_IN_RELEASE=true in .env (never in an EAS profile).",
  )
}

// Loopback / private-LAN hosts (localhost + RFC1918) are exempt from the release
// HTTPS guard below: a physical-device dev smoke reaches the account-service at the dev
// machine's LAN IP, which can't present a public TLS cert, and that traffic never leaves
// for the public internet — the plaintext leak this guard targets. A shipped build
// carries no localhost/LAN URLs (DEV_MACHINE_IP + local service URLs are dev-only), so
// this exemption never fires in a real release.
const isPrivateHostUrl = (url: string): boolean => {
  const host = url.replace(/^https?:\/\//, "").split(/[:/]/)[0]
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)
  )
}

// ATS is NSAllowsArbitraryLoads=true (interim — the enclave endpoint is a
// plain-HTTP rolling IP resolved at runtime), so iOS no longer enforces TLS
// for us. Keep the practical blast radius enclave-only by asserting every
// OTHER outbound base URL is HTTPS in release builds. A grep can't prove this:
// these values are env-injected at bundle time and rewritten by toDeviceUrl.
if (!__DEV__) {
  const nonEnclaveOutbound: Record<string, string> = {
    ADDRESS_REGISTRY_URL,
    ACCOUNT_SERVICE_URL,
    FAUCET_URL,
    NODE_URL,
    L1_RPC_URL,
    OXIDE_MANIFEST_URL: oxideEnvProfile?.manifestUrl ?? "",
    // The profile pointer earns its place here most of all: in profile mode it supplies every
    // address, the node URL and the oxide manifest, so plaintext hands the whole configuration to
    // anyone on the path.
    CONFIG_PROFILE_URL,
  }
  const insecure = Object.entries(nonEnclaveOutbound)
    .filter(([, url]) => url !== "" && !url.startsWith("https://") && !isPrivateHostUrl(url))
    .map(([name, url]) => `${name}=${url}`)
  if (insecure.length > 0) {
    throw new Error(
      "Release build has non-HTTPS outbound endpoints (ATS arbitrary-loads is on, " +
        `so TLS must be enforced here): ${insecure.join(", ")}`,
    )
  }
  if (ACCOUNT_SERVICE_TEST_MODE && !isPrivateHostUrl(ACCOUNT_SERVICE_URL)) {
    throw new Error(
      "EXPO_PUBLIC_ACCOUNT_SERVICE_TEST_MODE=true is only allowed with a private/local " +
        "account-service URL.",
    )
  }
  // A mainnet release binary must ship with its build-baked pointers filled: the
  // HTTPS guard above only checks non-empty URLs, so an empty mainnet pointer
  // passes silently and ships misconfigured. Scoped to mainnet so testnet/sandbox
  // (which tolerate an empty L1_RPC_URL today) stay byte-for-byte unchanged. The
  // oxide manifest URL and same-sha gitSha are enforced (thrown on empty) by the
  // profile resolver above; version defaults to the allowlisted v4.
  if (NETWORK === Network.MAINNET) {
    // Profile mode drops NODE_URL from the set: the version supplies it, and the schema already
    // forces https on every document off sandbox. The other two stay env-fed here, so
    // they stay required.
    const required = PROFILE_MODE
      ? { L1_RPC_URL, ACCOUNT_SERVICE_URL }
      : { NODE_URL, L1_RPC_URL, ACCOUNT_SERVICE_URL }
    const missing = Object.entries(required)
      .filter(([, url]) => url === "")
      .map(([name]) => name)
    if (missing.length > 0) {
      throw new Error(
        `Mainnet release build is missing required pointer(s): ${missing.join(", ")}. ` +
          "Set the corresponding EXPO_PUBLIC_*_MAINNET vars before building.",
      )
    }
  }
}

// ─── Profile tab ────────────────────────────────────────────────────────────

/**
 * Dev-only compile-time default for the Profile security meter. Set to a
 * non-null value here only for local QA / design review. The 3 meter states
 * for design parity are captured via SwiftUI `#Preview` macros — NOT via this
 * constant — so leaving it `null` is the right default for all builds.
 */
export const DEMO_SECURITY_LEVEL_DEFAULT: SecurityLevel | null = null

export const PROFILE_REFERRAL = {
  // Invite/referral cards are hidden for this version (both the Home
  // invite carousel and this Profile referral card). Flip back to `true`
  // to re-enable the Profile card once referrals ship.
  enabled: false,
  amountLabel: "$50",
  perInviteLabel: "$5",
} as const

export const PROFILE_EXTERNAL_URLS: Record<OpenExternalUrlKind, string> = {
  "twitter": "https://twitter.com/obsidionlabs",
  "app-store": "https://apps.apple.com/app/obsidion",
  "support": "https://obsidion.xyz/support",
  "report-bug": "https://github.com/obsidionlabs/obsidion-wallet/issues",
  "suggest-feature": "https://obsidion.xyz/feedback",
  "about": "https://obsidion.xyz/about",
}
