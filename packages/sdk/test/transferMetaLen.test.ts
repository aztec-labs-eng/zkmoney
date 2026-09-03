/**
 * Drift guard for TRANSFER_META_LEN: the `meta` passthrough length is aztec-nr's
 * `MAX_EVENT_SERIALIZED_LEN - 3`, so an SDK bump can move it. Both tokens are asserted because
 * paylink_note and deposit call `transfer` on whichever asset address they are handed — the
 * oxide token on testnet+, TestToken on sandbox — and a length mismatch is a selector mismatch.
 */
import { describe, expect, it } from "vitest"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { PAYLINK_MEMO_LEN, TRANSFER_META_LEN } from "@obsidion/core/constants"

async function metaParamLength(artifact: ContractArtifact): Promise<number> {
  const transfer = artifact.functions.find((f) => f.name === "transfer")
  expect(transfer, `${artifact.name} has no transfer function`).toBeDefined()
  const meta = transfer!.parameters.find((p) => p.name === "meta")
  expect(meta, `${artifact.name}.transfer has no meta parameter`).toBeDefined()
  expect(meta!.type.kind).toBe("array")
  return (meta!.type as unknown as { length: number }).length
}

const ARTIFACTS: Array<[string, () => Promise<{ default: unknown }>]> = [
  [
    "OxideToken",
    () =>
      import(
        "../../contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
        {
          with: { type: "json" },
        }
      ),
  ],
  [
    "TestToken",
    () =>
      import("../../contracts/src/artifacts/target/test_token/test_token-TestToken.json", {
        with: { type: "json" },
      }),
  ],
]

describe("TRANSFER_META_LEN", () => {
  it.each(ARTIFACTS)("matches %s.transfer's meta array length", async (_name, load) => {
    const artifact = loadContractArtifact((await load()).default as NoirCompiledContract)
    expect(await metaParamLength(artifact)).toBe(TRANSFER_META_LEN)
  })
})

const ESCROWS: Array<[string, () => Promise<{ default: unknown }>]> = [
  [
    "PaylinkDirect",
    () =>
      import(
        "../../contracts/src/artifacts/target/paylink_direct/paylink_direct-PaylinkDirect.json",
        {
          with: { type: "json" },
        }
      ),
  ],
  [
    "PaylinkEmail",
    () =>
      import("../../contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json", {
        with: { type: "json" },
      }),
  ],
]

describe("PAYLINK_MEMO_LEN", () => {
  it.each(ESCROWS)("matches %s.deposit's memo array length", async (_name, load) => {
    const artifact = loadContractArtifact((await load()).default as NoirCompiledContract)
    const deposit = artifact.functions.find((f) => f.name === "deposit")
    const memo = deposit?.parameters.find((p) => p.name === "memo")
    expect(memo?.type.kind).toBe("array")
    expect((memo!.type as unknown as { length: number }).length).toBe(PAYLINK_MEMO_LEN)
  })
})
