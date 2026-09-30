// The queue page's Registry read: the wallet's profile names the chain, the manifest names the
// Registry, `ownerOf(nameHash)` says whether the tag registered, and the session's own account says
// whose it is. The profile and manifest are read once per page; the owner on every ask.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeFunctionData, namehash, padHex, parseAbi, zeroAddress, type Hex } from "viem"
import { stagingDoc } from "../../config-client/test/fixture"
import {
  __resetRegistryOwnerForTests,
  readTagRegistration,
} from "../src/registration/registryOwner"

const PROFILE_URL = "https://cdn.example/profiles/v5/current.json"
const REGISTRY = "0xd27865e8b57d0c60d65ec86ba5fb9365a756b539"
const OWNER = "0x1234567890123456789012345678901234567890"
const OTHER = "0x9999999999999999999999999999999999999999"
const SESSION_OWNER_PATH = "/api/registration/owner"

/** The profile fixture's pinned entry, on the schema the manifest loader reads. */
function manifest() {
  const { oxide } = stagingDoc().versions["0.0.2"]
  return {
    schemaVersion: "4",
    deployments: [
      {
        label: "staging",
        updatedAt: "2026-08-11T00:00:00.000Z",
        deployedAt: "2026-08-01T00:00:00.000Z",
        portal: oxide.portal,
        token: `0x${"11".repeat(20)}`,
        l2Token: `0x${"22".repeat(32)}`,
        enclaveUrl: "https://enclave.example",
        rollupVersion: "1821665230",
        chainId: "11155111",
        nameRegistry: REGISTRY,
      },
    ],
  }
}

type RpcCall = { method: string; params: unknown[] }

/** What the campaign answers for the session: its handle and account, or a refusal status. */
type SessionOwner = { handle: string; account: string } | number

/**
 * The hosts the read touches. `owner` is what the Registry answers; `rpcFails` makes it 500;
 * `session` is the campaign's answer for the signed-in user's own account.
 */
function stubHosts(
  owner: Hex,
  rpcFails = false,
  session: SessionOwner = { handle: "alice", account: OWNER },
) {
  const doc = stagingDoc()
  const version = doc.versions[doc.current]
  const fetched: string[] = []
  const rpc: RpcCall[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (input === SESSION_OWNER_PATH) {
        fetched.push(input)
        return typeof session === "number" ? json({}, session) : json(session)
      }
      // viem normalizes the RPC URL (a trailing slash), so hosts compare as URLs.
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      ).href
      const same = (expected: string) => url === new URL(expected).href
      fetched.push(url)
      if (same(PROFILE_URL)) return json(doc)
      if (same(version.oxide.manifestUrl)) return json(manifest())
      if (same(version.l1RpcUrl)) {
        const body = JSON.parse(String(init?.body)) as RpcCall & { id: number }
        rpc.push({ method: body.method, params: body.params })
        if (rpcFails)
          return json(
            { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "down" } },
            500,
          )
        return json({ jsonrpc: "2.0", id: body.id, result: padHex(owner, { size: 32 }) })
      }
      return json({}, 404)
    }),
  )
  return { fetched, rpc }
}

beforeEach(() => {
  __resetRegistryOwnerForTests()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("readTagRegistration", () => {
  it("asks the manifest's Registry for the owner of the tag's wire name", async () => {
    vi.stubEnv("VITE_ENS_DOMAIN", "oxidestaging.eth")
    const { rpc } = stubHosts(OWNER)

    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("registered")

    expect(rpc).toHaveLength(1)
    const [{ method, params }] = rpc
    expect(method).toBe("eth_call")
    expect(params[0]).toMatchObject({
      to: REGISTRY,
      data: encodeFunctionData({
        abi: parseAbi(["function ownerOf(bytes32 nameHash) view returns (address)"]),
        functionName: "ownerOf",
        args: [namehash("alice.oxidestaging.eth")],
      }),
    })
  })

  it("a zero owner is unregistered, and the chain is looked up once for every tag", async () => {
    const { fetched, rpc } = stubHosts(zeroAddress)

    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unregistered")
    await expect(readTagRegistration("bobby", PROFILE_URL)).resolves.toBe("unregistered")
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unregistered")

    expect(fetched.filter((url) => url === new URL(PROFILE_URL).href)).toHaveLength(1)
    expect(rpc).toHaveLength(3)
    expect(fetched).not.toContain(SESSION_OWNER_PATH)
  })

  it("a tag that registers while the page is open is registered on the next ask", async () => {
    stubHosts(zeroAddress)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unregistered")

    const { rpc } = stubHosts(OWNER)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("registered")
    expect(rpc).toHaveLength(1)
  })

  it("asks made together share one owner read", async () => {
    const { rpc } = stubHosts(zeroAddress)

    await expect(
      Promise.all([
        readTagRegistration("alice", PROFILE_URL),
        readTagRegistration("alice", PROFILE_URL),
      ]),
    ).resolves.toEqual(["unregistered", "unregistered"])

    expect(rpc).toHaveLength(1)
  })

  // A hold that lapsed leaves the handle on this user while another key registers the tag.
  it("a tag another account registered is taken, never this user's", async () => {
    stubHosts(OTHER, false, { handle: "alice", account: OWNER })

    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("taken")
  })

  it("is unknown when the session cannot name its own account", async () => {
    stubHosts(OWNER, false, 503)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unknown")

    stubHosts(OWNER, false, 404)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unknown")
  })

  it("is unknown when the session now holds another tag", async () => {
    stubHosts(OWNER, false, { handle: "bobby", account: OWNER })

    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unknown")
  })

  it("refuses to run without a profile URL, and touches nothing", async () => {
    const { fetched } = stubHosts(OWNER)

    await expect(readTagRegistration("alice", undefined)).rejects.toThrow("VITE_CONFIG_PROFILE_URL")

    expect(fetched).toEqual([])
  })

  it("a failed read is unknown, and the next ask reads again", async () => {
    const failing = stubHosts(OWNER, true)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("unknown")
    expect(failing.rpc.length).toBeGreaterThan(0)

    const { rpc } = stubHosts(OWNER)
    await expect(readTagRegistration("alice", PROFILE_URL)).resolves.toBe("registered")
    expect(rpc).toHaveLength(1)
  })
})
