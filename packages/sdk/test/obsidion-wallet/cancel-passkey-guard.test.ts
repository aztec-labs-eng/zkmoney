/**
 * Abort gates at the two passkey-sign boundaries.
 *
 * The account entrypoint signs inside `createTxExecutionRequest` after its async hashing; the
 * sponsored rail signs inside `authorizeSponsoredBatch` after awaiting the intents signature hash.
 * Both read the live operation's signal immediately before `createAuthWit`, so a cancel that
 * lands during the hashing never opens the OS sheet. A spy `createAuthWit` that throws a
 * sentinel stands in for the sign.
 */
import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasFees } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stubGasSettingsFallback } from "../utils/obsidionWalletStubs.js"
import { ObsidionAccountEntrypoint } from "../../src/obsidion/alpha/account/ObsidionAccountEntrypoint.js"
import { authorizeSponsoredBatch } from "../../src/services/claimSponsor.js"
import { cancelOperation, startOperation } from "../../src/obsidion/cancel/operation.js"
import { provingProgress } from "@obsidion/proving-progress"

const SIGN_REACHED = "SIGN_REACHED"

beforeEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})
afterEach(() => {
  provingProgress.removeAllListeners()
  provingProgress.clearOperationContext()
})

describe("ObsidionAccountEntrypoint — pre-sign abort gate", () => {
  function makeEntrypoint() {
    const createAuthWit = vi.fn(async () => {
      throw new Error(SIGN_REACHED)
    })
    const entrypoint = new ObsidionAccountEntrypoint(
      AztecAddress.fromBigIntUnsafe(0x1234n),
      { createAuthWit } as any,
      31337,
      1,
    )
    return { entrypoint, createAuthWit }
  }

  const gasSettings = stubGasSettingsFallback({ maxFeesPerGas: new GasFees(100n, 200n) })
  const options = {
    txNonce: new Fr(0x1234n),
    feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
  }
  // Empty payload: the else branch runs the real entrypoint hashing before the gate, so reaching
  // the gate proves it sits after the hashing.
  const emptyExec = () => new ExecutionPayload([], [], [], [])

  it("rejects with AbortError and never signs when the live operation is aborted", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    const op = startOperation("send")
    cancelOperation(op.operationId)
    await expect(
      entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, {} as any, options),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("reaches the sign under a live, un-aborted operation", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    startOperation("send")
    await expect(
      entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, {} as any, options),
    ).rejects.toThrow(SIGN_REACHED)
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })

  it("reaches the sign with no operation at all", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    await expect(
      entrypoint.createTxExecutionRequest(emptyExec(), gasSettings, {} as any, options),
    ).rejects.toThrow(SIGN_REACHED)
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })

  it("the fee-payer wrap path never signs when the live operation is aborted", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    const op = startOperation("send")
    cancelOperation(op.operationId)
    await expect(
      entrypoint.wrapExecutionPayload(emptyExec(), {} as any, options),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("the fee-payer wrap path reaches the sign under a live operation", async () => {
    const { entrypoint, createAuthWit } = makeEntrypoint()
    startOperation("send")
    await expect(entrypoint.wrapExecutionPayload(emptyExec(), {} as any, options)).rejects.toThrow(
      SIGN_REACHED,
    )
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })
})

describe("authorizeSponsoredBatch — pre-sign abort gate", () => {
  const user = AztecAddress.fromBigIntUnsafe(0x42n)
  const intents = [Fr.fromString("0x1"), Fr.fromString("0x2")]

  function makeArgs() {
    const createAuthWit = vi.fn(async () => {
      throw new Error(SIGN_REACHED)
    })
    return {
      createAuthWit,
      run: () =>
        authorizeSponsoredBatch({} as any, {} as any, {} as any, user, { createAuthWit }, intents),
    }
  }

  it("a cancel that lands during the signature hash rejects before createAuthWit", async () => {
    const { createAuthWit, run } = makeArgs()
    const op = startOperation("send")
    const p = run()
    cancelOperation(op.operationId)
    await expect(p).rejects.toMatchObject({ name: "AbortError" })
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("reaches the sign when the operation stays live", async () => {
    const { createAuthWit, run } = makeArgs()
    startOperation("send")
    await expect(run()).rejects.toThrow(SIGN_REACHED)
    expect(createAuthWit).toHaveBeenCalledTimes(1)
  })
})
