/**
 * The migration relay reads the factory straight off the manifest tuple; mainnet ships a zero
 * placeholder there until oxide's ERC-4337 stack lands, and a zero is truthy — so the guard must
 * reject it before anything derives or predicts against it.
 */
import { describe, expect, it, vi } from "vitest"

// The module under test imports the passkey/app-attest platform surface; its native package
// cannot load under vitest, and these tests never reach it (the guard fires first).
vi.mock("react-native-passkey", () => ({ Passkey: {} }))

import { makeRegistryAddressUpdate } from "../src/migration/registryAddressUpdate"

const ZERO_L1 = `0x${"0".repeat(40)}`
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"

function manifest(accountFactory: string) {
  return {
    schemaVersion: "4",
    deployments: [
      {
        schemaVersion: "1",
        label: "v1",
        gitSha: "3e22bc848458039c94b406de93075581e00177e5",
        deployedAt: "2026-07-13T20:24:20.754Z",
        updatedAt: "2026-07-13T20:24:20.754Z",
        portal: PORTAL,
        token: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
        nameRegistry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
        accountMetadataRegistry: "0x2c4a1cbb0f7bcb2e5e5b6f8a5f0f4a1b8d3e9c07",
        accountFactory,
        entryPoint: "0x00000000000000000000000000000000000000e7",
        ensDomain: "oxidestaging.eth",
        depositFeeStore: "0x76186bfab616c3c7f5c8755456f5de0b85aa5601",
        resolverGatewayUrl: "https://resolver.example/{sender}/{data}.json",
        pool: "0x55021D52991974d60cdee55CB009C1b9d36c515A",
        l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
        l2SipaBroadcaster: "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
        enclaveUrl: "http://3.238.62.98:8080/rpc",
        rollupVersion: "2934756905",
        chainId: "11155111",
      } as Record<string, unknown>,
    ],
  }
}

function makeUpdate(accountFactory: string, seams: { makeL1Reader: ReturnType<typeof vi.fn> }) {
  return makeRegistryAddressUpdate({
    manifestUrl: "https://oxide.example/manifest.json",
    portal: PORTAL,
    accountServiceUrl: "https://account.example",
    accountServiceTestMode: false,
    isTestAccount: false,
    l1RpcUrl: "http://127.0.0.1:8545",
    chain: undefined,
    l2Address: `0x${"11".repeat(32)}`,
    getSecretKey: async () => {
      throw new Error("guard must fire before the secret is read")
    },
    fetchManifest: async () => manifest(accountFactory),
    getWebAuthnData: async () => ({} as never),
    makeL1Reader: seams.makeL1Reader as never,
  })
}

describe("registry address update — manifest factory guard", () => {
  it("rejects the zero placeholder before building the L1 reader", async () => {
    const makeL1Reader = vi.fn()
    await expect(makeUpdate(ZERO_L1, { makeL1Reader })()).rejects.toThrow(/accountFactory/)
    expect(makeL1Reader).not.toHaveBeenCalled()
  })

  it("rejects an absent factory the same way", async () => {
    const makeL1Reader = vi.fn()
    const update = makeRegistryAddressUpdate({
      manifestUrl: "https://oxide.example/manifest.json",
      portal: PORTAL,
      accountServiceUrl: "https://account.example",
      accountServiceTestMode: false,
      isTestAccount: false,
      l1RpcUrl: "http://127.0.0.1:8545",
      chain: undefined,
      l2Address: `0x${"11".repeat(32)}`,
      getSecretKey: async () => {
        throw new Error("guard must fire before the secret is read")
      },
      fetchManifest: async () => {
        const m = manifest(ZERO_L1)
        delete m.deployments[0]!.accountFactory
        return m
      },
      getWebAuthnData: async () => ({} as never),
      makeL1Reader: makeL1Reader as never,
    })
    await expect(update()).rejects.toThrow(/accountFactory/)
    expect(makeL1Reader).not.toHaveBeenCalled()
  })
})
