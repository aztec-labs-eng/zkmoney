/**
 * The old network's node: the fourth endpoint override, read only while an upgrade moves funds off
 * a retired rollup. Its record, its boot resolution, its label, its editor field and its own PXE
 * store, in one place.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  endpointDigest,
  normalizeEndpoint,
  readEndpointOverrides,
  writeEndpointOverrides,
} from "../src/config/endpointOverrides"
import { resolveBootConfig } from "../src/config/env"
import { EndpointFields, customEndpointsLabel, useEndpointEditor } from "../src/ui/endpointsEditor"
import { openSourceRollupWallet } from "../src/platform/sourceRollupWallet"
import { sandboxProfile, serve } from "./fixtures/sandboxProfile"

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  node: { getL1ContractAddresses: async () => ({ rollupAddress: { toString: () => "0xrollup" } }) },
  createWallet: vi.fn(async () => ({
    createObsidionAccount: async () => ({ getAuthProvider: () => "auth" }),
  })),
  createPxeStore: vi.fn(async () => ({ close: vi.fn() })),
}))

vi.mock("@obsidion/web-ds", () => ({ Icon: () => null }))
vi.mock("../src/config/env", async (original) => ({
  ...(await original<typeof import("../src/config/env")>()),
  getConfig: () => h.config,
}))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
  createNode: () => h.node,
  ObsidionWallet: { create: h.createWallet },
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({
    sessionKeys: async () => ({ secretKey: "secret", authProvider: "auth" }),
  }),
}))
vi.mock("../src/platform/storage/createPxeStore", () => ({ createPxeStore: h.createPxeStore }))

const OLD_PORTAL = "0x" + "ab".repeat(20)
const OLD_NODE = "http://old-node.test"
const MY_OLD_NODE = "https://my-old.example"
const DEFAULT = { source: "default", isDefault: true }
const CUSTOM = { source: "settings", isDefault: false }

/** The sandbox profile after a cutover: the earlier version stays, on its own node and portal. */
function cutOverProfile() {
  const profile = sandboxProfile()
  profile.versions["0.0.2"] = profile.versions["0.0.1"]
  profile.current = "0.0.2"
  profile.versions["0.0.1"] = {
    ...profile.versions["0.0.2"],
    nodeUrl: OLD_NODE,
    oxide: { ...profile.versions["0.0.2"].oxide, portal: OLD_PORTAL },
  }
  return profile
}

const boot = (profile: unknown, sourceNode?: string, env: Record<string, string> = {}) =>
  resolveBootConfig({
    env: {
      VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
      ...env,
    },
    fetchImpl: serve(profile),
    readEndpointOverrides: () => (sourceNode ? { sourceNode } : {}),
  })

beforeEach(() => localStorage.clear())
afterEach(() => vi.clearAllMocks())

describe("the old network's node", () => {
  it("is stored like the node, with no key of its own", () => {
    expect(writeEndpointOverrides({ sourceNode: ` ${MY_OLD_NODE}/rpc?t=A ` }, {})).toEqual({
      ok: true,
    })
    expect(readEndpointOverrides()).toEqual({ sourceNode: `${MY_OLD_NODE}/rpc?t=A` })
    expect(writeEndpointOverrides({ sourceNode: MY_OLD_NODE, nodeApiKey: "k" }, {})).toMatchObject({
      ok: false,
      kind: "nodeApiKey",
    })
  })

  it("defaults to the profile's node for each retired portal; the override replaces it with its own store", async () => {
    const { config } = await boot(cutOverProfile())
    expect([...config.sourceRollupNodes!]).toEqual([[OLD_PORTAL, OLD_NODE]])
    expect(config.endpoints.sourceNode).toEqual(DEFAULT)
    expect(config.sourceNodeEndpointDigest).toBeUndefined()

    const custom = (await boot(cutOverProfile(), MY_OLD_NODE)).config
    expect([...custom.sourceRollupNodes!]).toEqual([[OLD_PORTAL, MY_OLD_NODE]])
    expect(custom.endpoints.sourceNode).toEqual(CUSTOM)
    expect(custom.sourceNodeEndpointDigest).toBe(endpointDigest(normalizeEndpoint(MY_OLD_NODE)))
    // The active node is its own setting.
    expect(custom.nodeUrl).toBe("http://profile-node.test")
    expect(custom.endpoints.node).toEqual(DEFAULT)

    const retyped = (await boot(cutOverProfile(), "http://OLD-NODE.test/")).config
    expect(retyped.endpoints.sourceNode).toEqual({ source: "settings", isDefault: true })
    expect(retyped.sourceNodeEndpointDigest).toBeUndefined()

    const noOldNetwork = (await boot(sandboxProfile(), MY_OLD_NODE)).config
    expect(noOldNetwork.sourceRollupNodes!.size).toBe(0)
    expect(noOldNetwork.endpoints.sourceNode).toEqual(CUSTOM)
  })

  it("takes the build's archive node as the default, with the archive key for that node alone", async () => {
    const archive = {
      VITE_V5_ARCHIVE_NODE_URL: "https://archive.example",
      VITE_V5_ARCHIVE_NODE_API_KEY: "archive-key",
    }
    const { config } = await boot(cutOverProfile(), undefined, archive)
    expect([...config.sourceRollupNodes!]).toEqual([[OLD_PORTAL, "https://archive.example"]])
    expect(config.endpoints.sourceNode).toEqual(DEFAULT)
    expect(config.sourceRollupApiKey).toBe("archive-key")

    const retyped = (await boot(cutOverProfile(), "https://ARCHIVE.example/", archive)).config
    expect(retyped.endpoints.sourceNode).toEqual({ source: "settings", isDefault: true })
    expect(retyped.sourceRollupApiKey).toBe("archive-key")

    const custom = (await boot(cutOverProfile(), MY_OLD_NODE, archive)).config
    expect([...custom.sourceRollupNodes!]).toEqual([[OLD_PORTAL, MY_OLD_NODE]])
    expect(custom.sourceRollups?.map((source) => source.nodeUrl)).toEqual([MY_OLD_NODE])
    expect(custom.endpoints.sourceNode).toEqual(CUSTOM)
    expect(custom.sourceRollupApiKey).toBeUndefined()
  })

  it("is labeled 'old node'; a kind the config does not report counts as the default", () => {
    expect(customEndpointsLabel({ node: DEFAULT, sourceNode: CUSTOM })).toBe("Custom old node")
    expect(customEndpointsLabel({ node: CUSTOM, l1Rpc: DEFAULT, enclave: DEFAULT })).toBe(
      "Custom node",
    )
  })

  it("has its own editor field and commits beside the node", async () => {
    let editor!: ReturnType<typeof useEndpointEditor>
    function Harness() {
      editor = useEndpointEditor()
      return <EndpointFields editor={editor} />
    }
    const container = document.body.appendChild(document.createElement("div"))
    const root: Root = createRoot(container)
    await act(async () => root.render(<Harness />))
    expect(container.querySelector('label[for="endpoint-sourceNode"]')?.textContent).toBe(
      "Old network node URL",
    )
    expect(container.textContent).toContain("Only used to upgrade funds from the old network")

    await act(async () => editor.edit({ node: "https://new.example", sourceNode: MY_OLD_NODE }))
    await act(async () => void editor.commit())
    expect(readEndpointOverrides()).toEqual({
      node: "https://new.example",
      sourceNode: MY_OLD_NODE,
    })
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens a custom old node over its own PXE store", async () => {
    h.config = { proverEnabled: false, sourceNodeEndpointDigest: "d".repeat(32) }
    const account = { getAuthProvider: () => "auth" } as never
    await expect(openSourceRollupWallet(MY_OLD_NODE, account)).resolves.toHaveProperty("wallet")
    expect(h.createPxeStore).toHaveBeenCalledWith("0xrollup", "d".repeat(32))
  })
})
