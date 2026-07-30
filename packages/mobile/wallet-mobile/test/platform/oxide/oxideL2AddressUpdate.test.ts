import { describe, expect, it, vi } from "vitest"
import {
  type Address,
  type Hex,
  decodeAbiParameters,
  decodeFunctionData,
  parseAbiParameters,
} from "viem"
import { OxideAccountAbi, AccountRegistryAbi } from "@oxide/l1-contracts"
import {
  runOxideL2AddressUpdate,
  type OxideL2AddressUpdateDeps,
} from "@/platform/oxide/oxideL2AddressUpdate"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const ENTRY_POINT = `0x${"ee".repeat(20)}` as Address
const OXIDE_ACCOUNT = `0x${"a1".repeat(20)}` as Address
const L2_ADDRESS = `0x${"77".repeat(32)}` as Hex
const ROLLUP_VERSION = 1_095_927_382n
const HASH = `0x${"ab".repeat(32)}` as Hex
const SIG = `0x${"e5".repeat(65)}` as Hex

function makeDeps(over: Partial<OxideL2AddressUpdateDeps> = {}) {
  const sponsor = vi.fn(async (req: { keyId: string; userOp: { callData: Hex } }) => ({
    userOp: { ...req.userOp, paymasterAndData: `0x${"dd".repeat(52)}` as Hex },
    userOpHash: HASH,
  }))
  const bundle = vi.fn(async () => ({}))
  // The account's active-key signer (r1/passkey in prod). Asserts it signs the
  // hash the sponsor returned, then returns a fixed signature.
  const signUserOpHash = vi.fn(async (_hash: Hex) => SIG)
  const deps: OxideL2AddressUpdateDeps = {
    registry: REGISTRY,
    entryPoint: ENTRY_POINT,
    oxideAccount: OXIDE_ACCOUNT,
    l2Address: L2_ADDRESS,
    rollupVersion: ROLLUP_VERSION,
    signUserOpHash,
    accountService: { sponsor, bundle } as unknown as OxideL2AddressUpdateDeps["accountService"],
    attest: { ensureRegisteredKey: vi.fn(async () => "key-1") },
    l1: {
      getAccountNonce: vi.fn(async () => 0n),
      getUserOpHash: vi.fn(async () => HASH),
    },
    ...over,
  }
  return { deps, sponsor, bundle, signUserOpHash }
}

/** Decode the sponsored op's callData into its inner ERC-7821 calls. */
function innerCalls(callData: Hex) {
  const decoded = decodeFunctionData({ abi: OxideAccountAbi, data: callData })
  const executionData = (decoded.args as [Hex, Hex])[1]
  const [calls] = decodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes data)[]"),
    executionData,
  ) as [readonly { target: Address; value: bigint; data: Hex }[]]
  return calls
}

describe("runOxideL2AddressUpdate", () => {
  it("builds the single updateUserL2Address call opAllowlist sanctions (U1 cross-check)", async () => {
    const { deps, sponsor } = makeDeps()
    await runOxideL2AddressUpdate(deps)
    const sponsoredCallData = sponsor.mock.calls[0][0].userOp.callData
    const calls = innerCalls(sponsoredCallData)
    expect(calls).toHaveLength(1)
    expect(calls[0].target.toLowerCase()).toBe(REGISTRY.toLowerCase())
    expect(calls[0].value).toBe(0n)
    const fn = decodeFunctionData({ abi: AccountRegistryAbi, data: calls[0].data })
    expect(fn.functionName).toBe("updateUserL2Address")
    expect(fn.args).toEqual([L2_ADDRESS, ROLLUP_VERSION])
  })

  it("signs the hash-verified op with the account's active key and bundles it", async () => {
    const { deps, bundle, signUserOpHash } = makeDeps()
    const result = await runOxideL2AddressUpdate(deps)
    expect(result.oxideAccount).toBe(OXIDE_ACCOUNT)
    expect(signUserOpHash).toHaveBeenCalledWith(HASH)
    expect(bundle).toHaveBeenCalledOnce()
    const bundled = bundle.mock.calls[0][0] as { userOp: { signature: Hex }; userOpHash: Hex }
    expect(bundled.userOpHash).toBe(HASH)
    expect(bundled.userOp.signature).toBe(SIG)
  })

  it("rejects a sponsor that altered the op (hash mismatch) and never bundles", async () => {
    const { deps, bundle } = makeDeps({
      l1: {
        getAccountNonce: vi.fn(async () => 0n),
        getUserOpHash: vi.fn(async () => `0x${"cc".repeat(32)}` as Hex), // ≠ sponsored HASH
      },
    })
    await expect(runOxideL2AddressUpdate(deps)).rejects.toThrow(/altered the op/)
    expect(bundle).not.toHaveBeenCalled()
  })
})
