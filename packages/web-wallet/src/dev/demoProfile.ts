import { featuresUrlOf } from "@obsidion/config-client/features-url"
import { MAINNET_CHAIN_ID } from "@obsidion/l1-contracts/deposit_tokens.js"
import type { ResolveBootConfigInput } from "../config/env"
import { DEMO_ACROSS_EXIT, DEMO_OXIDE_TUPLE } from "./demoFixtures"

export const DEMO_PROFILE_ID = "demo"
export const DEMO_L1_CHAIN_ID = 31337
export const DEMO_PROFILE_URL = "http://demo.invalid/profiles/demo.json"
const DEMO_FEATURES_URL = "http://demo.invalid/features/demo.json"

const F32 = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

export function demoProfile(): Record<string, unknown> {
  return {
    profileId: DEMO_PROFILE_ID,
    network: "sandbox",
    publishedAt: "2026-01-01T00:00:00.000Z",
    shared: {
      l1ChainId: DEMO_L1_CHAIN_ID,
      xmtpEnv: "local",
      rollupVersion: DEMO_OXIDE_TUPLE.rollupVersion,
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-01-01T00:00:00.000Z",
        nodeUrl: "http://demo.invalid/node",
        l1RpcUrl: "http://demo.invalid/l1",
        accountServiceUrl: "http://demo.invalid/account",
        zkmoneyApiUrl: "http://demo.invalid/api",
        paylinkDomain: "http://demo.invalid/paylink",
        oxide: {
          manifestUrl: "http://demo.invalid/oxide/sandbox.json",
          portal: DEMO_OXIDE_TUPLE.portal,
        },
        portals: { main: [DEMO_OXIDE_TUPLE.portal], savings: [] },
        contracts: {
          obsidionAccountAlpha: { classId: F32(1) },
          paylinkDirect: { classId: F32(2) },
          paylinkEmail: { classId: F32(3) },
        },
      },
    },
  }
}

export function demoFeatures(): Record<string, unknown> {
  return {
    schemaVersion: "1",
    profileId: DEMO_PROFILE_ID,
    network: "sandbox",
    features: {
      across: {
        apiUrl: "http://demo.invalid/across",
        oxide: { exit: DEMO_ACROSS_EXIT.id },
        chains: [
          { chainId: 8453, name: "Base", etaMinutes: 7, rpcUrl: "http://demo.invalid/base" },
          { chainId: 42161, name: "Arbitrum", etaMinutes: 7, rpcUrl: "http://demo.invalid/arb" },
          { chainId: 10, name: "Optimism", etaMinutes: 7, rpcUrl: "http://demo.invalid/op" },
        ].map((chain) => ({
          ...chain,
          in: [
            { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
            { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" },
            { symbol: "DAI", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb" },
            { symbol: "ETH", native: true },
          ],
          out: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
        })),
      },
    },
  }
}

export function demoBootInput(
  base: Record<string, string | undefined> = import.meta.env,
): Pick<ResolveBootConfigInput, "env" | "fetchImpl" | "demoStorage" | "swapChainId"> {
  const swapChainId = Number(MAINNET_CHAIN_ID)
  if (base.MODE === "ui-capture")
    return { env: base, demoStorage: true, swapChainId, fetchImpl: captureFetch(base) }
  return {
    demoStorage: true,
    swapChainId,
    env: {
      ...base,
      VITE_NETWORK: "sandbox",
      VITE_CONFIG_PROFILE_URL: DEMO_PROFILE_URL,
      VITE_CONFIG_EXPECTED_PROFILE_ID: DEMO_PROFILE_ID,
    },
    fetchImpl: (async (input: RequestInfo | URL) =>
      new Response(
        JSON.stringify(String(input) === DEMO_FEATURES_URL ? demoFeatures() : demoProfile()),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
  }
}

function captureFetch(env: Record<string, string | undefined>): typeof fetch {
  const features = featuresUrlOf(env.VITE_CONFIG_PROFILE_URL ?? "")
  return (input, init) =>
    String(input) === features
      ? Promise.resolve(
          new Response(
            JSON.stringify({ ...demoFeatures(), profileId: env.VITE_CONFIG_EXPECTED_PROFILE_ID }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        )
      : fetch(input, init)
}
