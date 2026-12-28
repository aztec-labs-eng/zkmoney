// @vitest-environment node
/**
 * The dapp adapter and the Operation flow together: a send that fails past submit stays an open
 * Operation, and the waiting dapp gets the chain's answer, not a pending receipt.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import type {
  DappTxContext,
  DappTxPlan,
  ObsidionAccount,
  ObsidionWallet,
  planDappTx,
  sendDappTx,
} from "@obsidion/sdk"
import { runDappSend } from "@obsidion/wallet-features/flows/dapp/dappSend"
import { ReadGrants } from "@obsidion/wallet-features/flows/dapp/readGrants"
import { createDappWallet, DappRequests } from "../../src/dapp/dappWallet"

const USER = AztecAddress.fromStringUnsafe(`0x${"01".repeat(32)}`)
const DEX = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const HASH = `0x${"0c".repeat(32)}`
const PLAN: DappTxPlan = {
  intents: [new Fr(1n)],
  calls: [
    {
      contract: DEX.toString(),
      selector: "0x01020304",
      functionName: "swap",
      args: [],
      fields: [],
    },
  ],
  authorizations: [
    { contract: DEX.toString(), selector: "0x0a0b0c0d", args: [], fields: [], caller: "0x1" },
  ],
}

const receipt = (mined: boolean) => ({
  txHash: HASH,
  status: mined ? "checkpointed" : "pending",
  isPending: () => !mined,
  isDropped: () => false,
  isMined: () => mined,
  hasExecutionSucceeded: () => true,
})

it("keeps a send that failed past submit open, and gives the waiting dapp the mined receipt", async () => {
  const now = () => 1000
  const session = {
    operations: createOperations({ db: openDatabase(memoryBackend()), now }),
    page: { prover: createProver({ now }), now },
  }
  let polls = 0
  const node = {
    getContract: () => Promise.resolve(undefined),
    getTxReceipt: () => Promise.resolve(receipt(polls++ > 1) as never),
  }
  const requests = new DappRequests()
  requests.subscribe((pending) => pending.forEach((p) => p.approve()))
  // The sdk's part: the hash goes on the Operation, the proof reports it, then the socket drops.
  const send = (async (
    _ctx: unknown,
    _exec: unknown,
    _plan: unknown,
    hooks: { operationId: string; onTxHash: (h: string) => Promise<void> },
  ) => {
    await hooks.onTxHash(HASH)
    await session.page.prover.turn(async ({ stage }) =>
      stage(ProvingStage.Mining, hooks.operationId, HASH),
    )
    throw new Error("socket closed")
  }) as unknown as typeof sendDappTx
  const dapp = createDappWallet("https://dapp.example", "app", {
    wallet: { node } as unknown as ObsidionWallet,
    account: { getAddress: () => USER } as unknown as ObsidionAccount,
    txContext: () => Promise.resolve({} as DappTxContext),
    requests,
    grants: new ReadGrants(),
    log: () => {},
    signal: new AbortController().signal,
    tx: { plan: (() => Promise.resolve(PLAN)) as unknown as typeof planDappTx, send },
    runSend: (call, run) =>
      runDappSend(session, () => false, node, { ...call, networkId: "sandbox" }, run),
  })
  const call = {
    name: "swap",
    to: DEX,
    selector: await FunctionSelector.fromSignature("swap(Field)"),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: [],
    returnTypes: [],
  }
  const result = (await dapp.sendTx(new ExecutionPayload([call as never], [], []), {
    from: USER,
  } as never)) as { receipt: { status: string } }
  expect(result.receipt.status).toBe("checkpointed")
  expect(session.operations.view.get().records).toEqual([
    expect.objectContaining({ kind: "dapp-call", state: "sent", txHash: HASH }),
  ])
}, 15_000)
