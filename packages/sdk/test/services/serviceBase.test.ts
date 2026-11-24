import { afterEach, describe, expect, it, vi } from "vitest"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { BatchCall } from "@aztec-labs/aztec.js/contracts"
import { TxSimulationResultWithAppOffset } from "@aztec-labs/aztec.js/wallet"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import {
  ExecutionPayload,
  MinedTxReceipt,
  TxExecutionResult,
  TxHash,
  TxStatus,
} from "@aztec-labs/stdlib/tx"
import { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  Network,
  NodeContractServiceStorage,
} from "@obsidion/contracts"
import { ObsidionWallet, type TxHashCallback } from "../../src/obsidion/ObsidionWallet.js"
import {
  type BaseServiceMethodOptions,
  ServiceBase,
  ServiceContractBase,
} from "../../src/services/ServiceBase.js"

const fakeSigner = () => ({} as RegisteredTeeSigner)
const TOKEN = AztecAddress.fromStringUnsafe(`0x${"07".repeat(32)}`)

describe("ServiceBase.setTeeSigner clear path", () => {
  class TestService extends ServiceBase {
    constructor() {
      super({} as never)
    }
    public probe(): RegisteredTeeSigner {
      return this.getTeeSigner()
    }
  }

  it("setTeeSigner(undefined) clears a previously-wired signer", () => {
    const service = new TestService()
    const signer = fakeSigner()

    service.setTeeSigner(signer)
    expect(service.probe()).toBe(signer)

    service.setTeeSigner(undefined)
    expect(() => service.probe()).toThrow(/TEE signer not wired/)
  })

  it("setTeeSigner(signer) replaces a previously-wired signer", () => {
    const service = new TestService()
    const signerA = fakeSigner()
    const signerB = fakeSigner()

    service.setTeeSigner(signerA)
    expect(service.probe()).toBe(signerA)

    service.setTeeSigner(signerB)
    expect(service.probe()).toBe(signerB)
  })
})

describe("ServiceContractBase registration", () => {
  class TokenProbe extends ServiceContractBase {
    constructor(wallet: ObsidionWallet) {
      super(DEFAULT_CONTRACTS.oxideToken, wallet)
    }
    public registered(): Promise<void> {
      return this.ensureContractsRegistered()
    }
  }

  /** A wallet over its own contract service and an empty PXE that counts registrations. */
  async function walletWithPxe() {
    const pxe = {
      registered: 0,
      getContractArtifact: async () => undefined,
      getContractInstance: async () => undefined,
      registerContractClass: async () => {},
      registerContract: async () => {
        pxe.registered++
      },
    }
    const node = {
      getContract: async (address: AztecAddress) => ({
        address,
        currentContractClassId: "token-class",
        originalContractClassId: "token-class",
      }),
    }
    const contractService = new ContractService(
      new NodeContractServiceStorage(Network.TESTNET),
      node as never,
      pxe as never,
      Network.TESTNET,
      { source: "local-ledger", oxideEnvProfile: null },
    )
    await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, TOKEN)
    return { wallet: { contractService } as unknown as ObsidionWallet, pxe }
  }

  it("registers a contract in each wallet's PXE", async () => {
    const first = await walletWithPxe()
    const second = await walletWithPxe()
    await new TokenProbe(first.wallet).registered()
    await new TokenProbe(second.wallet).registered()
    expect(first.pxe.registered).toBe(1)
    expect(second.pxe.registered).toBe(1)
  })
})

describe("ServiceBase.sendAndWait onTxHash", () => {
  afterEach(() => vi.restoreAllMocks())

  /** A wallet over a fake PXE and node; `received` lists the hashes the node was sent, in order. */
  function walletOverFakeNode() {
    const received: string[] = []
    const pxe = {
      sync: async () => {},
      getSyncedBlockHeader: async () => ({ globalVariables: { blockNumber: 1 } }),
      proveTx: async () => ({
        publicInputs: {
          gasUsed: Gas.empty(),
          expirationTimestamp: 0n,
          constants: { anchorBlockHeader: { globalVariables: { timestamp: 0n } } },
        },
        getOffchainEffects: () => [],
        toTx: async () => ({ getTxHash: () => TxHash.fromField(new Fr(7)) }),
      }),
    }
    const node = {
      getNodeInfo: async () => ({
        l1ChainId: 1,
        rollupVersion: 1,
        txsLimits: { gas: { daGas: 1e9, l2Gas: 1e9 } },
      }),
      getTxEffect: async () => undefined,
      sendTx: async (tx: { getTxHash(): TxHash }) => void received.push(tx.getTxHash().toString()),
      getTxReceipt: async (hash: TxHash) =>
        new MinedTxReceipt(
          hash,
          TxStatus.PROPOSED,
          TxExecutionResult.SUCCESS,
          1n,
          {} as never,
          1 as never,
          1 as never,
          0,
          1 as never,
          undefined,
        ),
    }
    vi.spyOn(BaseWallet.prototype, "simulateViaEntrypoint").mockResolvedValue(
      TxSimulationResultWithAppOffset.fromResultAndOffset(
        {
          privateExecutionResult: {
            entrypoint: { offchainEffects: [], nestedExecutionResults: [] },
          },
          publicInputs: { gasUsed: Gas.empty() },
        } as never,
        0,
      ),
    )
    vi.spyOn(BaseWallet.prototype, "createTxExecutionRequestFromPayloadAndFee").mockResolvedValue(
      {} as never,
    )
    return { wallet: new ObsidionWallet(pxe as never, node as never, "0xrollup"), received }
  }

  class Sender extends ServiceBase {
    public send(
      options: Omit<BaseServiceMethodOptions, "sendOptions"> & { onTxHash?: TxHashCallback },
    ) {
      return this.sendAndWait(
        async () => ({
          interaction: new BatchCall(this.wallet, [new ExecutionPayload([{} as never], [], [])]),
        }),
        ({ txHash }) => txHash,
        {
          ...options,
          sendOptions: {
            from: NO_FROM,
            fee: { gasSettings: { maxFeesPerGas: new GasFees(1, 1) } },
          } as never,
        },
      )
    }
  }

  it("hands the tx's hash to onTxHash before the node receives the tx", async () => {
    const { wallet, received } = walletOverFakeNode()
    const seen: { hash: string; nodeHadIt: boolean }[] = []

    const { sentTx, txPromise } = new Sender(wallet).send({
      silent: true,
      onTxHash: async (hash) => void seen.push({ hash, nodeHadIt: received.includes(hash) }),
    })
    const { txHash } = await sentTx

    expect(seen).toEqual([{ hash: txHash, nodeHadIt: false }])
    expect(received).toEqual([txHash])
    await expect(txPromise).resolves.toBe(txHash)
  })

  it("sends and settles the same way without onTxHash", async () => {
    const { wallet, received } = walletOverFakeNode()

    const { sentTx, txPromise } = new Sender(wallet).send({ silent: true })
    const { txHash } = await sentTx

    expect(received).toEqual([txHash])
    await expect(txPromise).resolves.toBe(txHash)
  })

  it("sends nothing when onTxHash rejects", async () => {
    const { wallet, received } = walletOverFakeNode()

    const { sentTx, txPromise } = new Sender(wallet).send({
      silent: true,
      onTxHash: async () => {
        throw new Error("could not save the hash")
      },
    })
    await Promise.all([
      expect(sentTx).rejects.toThrow("could not save the hash"),
      expect(txPromise).rejects.toThrow("could not save the hash"),
    ])
    expect(received).toEqual([])
  })
})
