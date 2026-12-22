import { type Block, createBlock, createBlockFromRLP } from "@ethereumjs/block"
import { type Common, Hardfork, Mainnet, createCustomCommon } from "@ethereumjs/common"
import { type TypedTransaction, createTx, createTxFromRLP } from "@ethereumjs/tx"
import {
  Account,
  Address,
  bigIntToBytes,
  bytesToHex,
  createAddressFromPrivateKey,
  createAddressFromString,
  hexToBytes,
  setLengthLeft,
} from "@ethereumjs/util"
import { type RunTxResult, type VM, buildBlock, createVM, runTx } from "@ethereumjs/vm"
import {
  JournalStateManager,
  JournalStore,
  type StateDiffJson,
  type StateSource,
  diffFromJson,
  diffToJson,
  emptySource,
  isEmptyDiff,
} from "./journal-state"

type Hex = `0x${string}`

export const ANVIL_KEYS: readonly Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
]

const ETHER = 10n ** 18n
const ZERO32 = new Uint8Array(32)
const MAX_TX_SIZE = 128 * 1024
const MAX_TX_GAS = 2n ** 24n

export interface L1ChainOptions {
  chainId?: number
  hardfork?: `${Hardfork}`
  genesisTimestamp?: number
  now?: () => number
  devKeys?: readonly Hex[]
  devBalance?: bigint
  gasLimit?: bigint
  source?: StateSource
  slotsInAnEpoch?: number
}

export interface MinedTx {
  hash: Hex
  blockNumber: number
  index: number
  from: Hex
  to: Hex | null
  contractAddress: Hex | null
  status: 0 | 1
  gasUsed: bigint
  cumulativeGasUsed: bigint
  effectiveGasPrice: bigint
  logsBloom: Hex
  type: number
  logs: { address: Hex; topics: Hex[]; data: Hex }[]
}

export interface LogFilter {
  fromBlock?: number
  toBlock?: number
  blockHash?: Hex
  address?: Hex | Hex[]
  topics?: (Hex | Hex[] | null)[]
}

export interface LogEntry {
  address: Hex
  topics: Hex[]
  data: Hex
  blockNumber: number
  blockHash: Hex
  transactionHash: Hex
  transactionIndex: number
  logIndex: number
}

export interface CallOutcome {
  ok: boolean
  returnData: Hex
  gasUsed: bigint
  gasRefund?: bigint
  logs: { address: Hex; topics: Hex[]; data: Hex }[]
  error?: string
}

export interface CallRequest {
  from?: Hex
  to?: Hex | null
  data?: Hex
  input?: Hex
  value?: bigint
  gas?: bigint
  gasPrice?: bigint
  maxFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
}

export type StateOverrides = Record<
  string,
  {
    balance?: bigint
    nonce?: bigint
    code?: Hex
    state?: Record<string, Hex>
    stateDiff?: Record<string, Hex>
  }
>

export interface BlockOverrides {
  number?: bigint
  time?: bigint
  baseFeePerGas?: bigint
  gasLimit?: bigint
  feeRecipient?: Hex
}

export interface L1Snapshot {
  version: 1
  chainId: number
  hardfork: string
  devKeys: Hex[]
  clock: { offset: number; nextTimestamp: number | null; interval: number | null }
  blocks: Hex[]
  diffs: StateDiffJson[]
  txs: (Omit<MinedTx, "gasUsed" | "cumulativeGasUsed" | "effectiveGasPrice"> & {
    gasUsed: string
    cumulativeGasUsed: string
    effectiveGasPrice: string
  })[]
}

export class L1Chain {
  readonly common: Common
  readonly devKeys: readonly Hex[]
  private readonly store: JournalStore
  private readonly state: JournalStateManager
  private vm!: VM
  private readonly blocks: Block[] = []
  private readonly blockByHash = new Map<string, number>()
  private readonly txs = new Map<string, MinedTx>()
  private readonly txsByBlock: Hex[][] = []
  private readonly impersonated = new Set<string>()
  private readonly waiting = new Map<Hex, Map<bigint, TypedTransaction>>()
  automine = true
  slotsInAnEpoch = 32
  private readonly blockListeners = new Set<() => void>()

  taggedBlock(tag: "safe" | "finalized"): number {
    const head = Number(this.head.header.number)
    return Math.max(0, head - this.slotsInAnEpoch * (tag === "safe" ? 1 : 2))
  }
  private readonly now: () => number
  private clock = {
    offset: 0,
    nextTimestamp: null as number | null,
    interval: null as number | null,
  }
  private nextBaseFee: bigint | null = null

  private constructor(private readonly opts: L1ChainOptions) {
    this.common = createCustomCommon({ chainId: opts.chainId ?? 31337 }, Mainnet, {
      hardfork: opts.hardfork ?? Hardfork.Osaka,
    })
    this.devKeys = opts.devKeys ?? ANVIL_KEYS
    this.slotsInAnEpoch = opts.slotsInAnEpoch ?? 32
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000))
    this.store = new JournalStore(opts.source ?? emptySource)
    this.state = new JournalStateManager(this.store)
  }

  static async create(opts: L1ChainOptions = {}): Promise<L1Chain> {
    const chain = new L1Chain(opts)
    await chain.init()
    return chain
  }

  get chainId(): number {
    return Number(this.common.chainId())
  }

  get head(): Block {
    return this.blocks[this.blocks.length - 1]
  }

  devAddresses(): Hex[] {
    return this.devKeys.map((key) => createAddressFromPrivateKey(hexToBytes(key)).toString() as Hex)
  }

  private async init(): Promise<void> {
    this.vm = await this.makeVM(this.state)
    for (const key of this.devKeys) {
      const address = createAddressFromPrivateKey(hexToBytes(key))
      await this.state.putAccount(address, new Account(0n, this.opts.devBalance ?? 10_000n * ETHER))
    }
    const stateRoot = await this.state.getStateRoot()
    this.store.seal(this.state.takePending())
    const genesis = createBlock(
      {
        header: {
          number: 0n,
          gasLimit: this.opts.gasLimit ?? 30_000_000n,
          timestamp: BigInt(this.opts.genesisTimestamp ?? this.now()),
          baseFeePerGas: 1_000_000_000n,
          excessBlobGas: 0n,
          blobGasUsed: 0n,
          parentBeaconBlockRoot: ZERO32,
          stateRoot,
        },
      },
      { common: this.common, setHardfork: false },
    )
    this.pushBlock(genesis, [])
  }

  private async makeVM(
    stateManager: JournalStateManager,
    contractSenders: { has(address: string): boolean } = this.impersonated,
  ): Promise<VM> {
    const blocks = this.blocks
    const blockchain = {
      async getBlock(number: number) {
        const block = blocks[number]
        if (!block) throw new Error(`l1-sim: no block ${number}`)
        return block
      },
      async putBlock() {},
      shallowCopy() {
        return blockchain
      },
    }
    const vm = await createVM({
      common: this.common.copy(),
      stateManager,
      blockchain: blockchain as never,
    })
    return Object.assign(vm, { contractSendersAllowed: contractSenders })
  }

  onBlock(listener: () => void): () => void {
    this.blockListeners.add(listener)
    return () => this.blockListeners.delete(listener)
  }

  private pushBlock(block: Block, hashes: Hex[]): void {
    this.blocks.push(block)
    this.blockByHash.set(bytesToHex(block.hash()), Number(block.header.number))
    this.txsByBlock.push(hashes)
    if (this.blockListeners.size)
      setTimeout(() => this.blockListeners.forEach((listener) => listener()))
  }

  blockAt(number: number): Block | undefined {
    return this.blocks[number]
  }

  blockByHashHex(hash: Hex): Block | undefined {
    const number = this.blockByHash.get(hash.toLowerCase())
    return number === undefined ? undefined : this.blocks[number]
  }

  txHashesOf(number: number): Hex[] {
    return this.txsByBlock[number] ?? []
  }

  minedTx(hash: Hex): MinedTx | undefined {
    return this.txs.get(hash.toLowerCase())
  }

  txObject(hash: Hex): { tx: TypedTransaction; mined: MinedTx } | undefined {
    const mined = this.minedTx(hash)
    if (!mined) return undefined
    const tx = this.blocks[mined.blockNumber].transactions[mined.index]
    return { tx, mined }
  }

  pendingTx(hash: Hex): TypedTransaction | undefined {
    const wanted = hash.toLowerCase()
    for (const byNonce of this.waiting.values())
      for (const tx of byNonce.values()) if (bytesToHex(tx.hash()) === wanted) return tx
    return undefined
  }

  dropTransaction(hash: Hex): Hex | null {
    const tx = this.pendingTx(hash)
    if (!tx) return null
    this.waiting.get(tx.getSenderAddress().toString() as Hex)?.delete(tx.nonce)
    return bytesToHex(tx.hash()) as Hex
  }

  async pendingNonce(address: Hex): Promise<bigint> {
    const waiting = this.waiting.get(address.toLowerCase() as Hex)
    let nonce = await this.getNonce(address, this.store.head)
    while (waiting?.has(nonce)) nonce++
    return nonce
  }

  view(block: number): JournalStateManager {
    return this.state.viewAt(block, block >= this.store.head)
  }

  async getBalance(address: Hex, block: number): Promise<bigint> {
    return (await this.view(block).getAccount(createAddressFromString(address)))?.balance ?? 0n
  }

  async getNonce(address: Hex, block: number): Promise<bigint> {
    return (await this.view(block).getAccount(createAddressFromString(address)))?.nonce ?? 0n
  }

  async getCode(address: Hex, block: number): Promise<Hex> {
    return bytesToHex(await this.view(block).getCode(createAddressFromString(address))) as Hex
  }

  async getStorageAt(address: Hex, slot: bigint, block: number): Promise<Hex> {
    const value = await this.view(block).getStorage(
      createAddressFromString(address),
      setLengthLeft(bigIntToBytes(slot), 32),
    )
    return bytesToHex(setLengthLeft(value, 32)) as Hex
  }

  getLogs(filter: LogFilter): LogEntry[] {
    let from = filter.fromBlock ?? this.store.head
    let to = filter.toBlock ?? this.store.head
    if (filter.blockHash) {
      const number = this.blockByHash.get(filter.blockHash.toLowerCase())
      if (number === undefined) return []
      from = to = number
    }
    const addresses = filter.address
      ? new Set(
          (Array.isArray(filter.address) ? filter.address : [filter.address]).map((a) =>
            a.toLowerCase(),
          ),
        )
      : null
    const out: LogEntry[] = []
    for (let n = Math.max(0, from); n <= Math.min(to, this.store.head); n++) {
      let logIndex = 0
      const blockHash = bytesToHex(this.blocks[n].hash()) as Hex
      for (const hash of this.txsByBlock[n]) {
        const mined = this.txs.get(hash)!
        for (const log of mined.logs) {
          const index = logIndex++
          if (addresses && !addresses.has(log.address)) continue
          if (!topicsMatch(log.topics, filter.topics)) continue
          out.push({
            ...log,
            blockNumber: n,
            blockHash,
            transactionHash: hash,
            transactionIndex: mined.index,
            logIndex: index,
          })
        }
      }
    }
    return out
  }

  async sendRawTransaction(raw: Hex): Promise<Hex> {
    const bytes = hexToBytes(raw)
    const tx = createTxFromRLP(bytes, { common: this.common })
    this.admit(tx, bytes.length)
    return this.submit(tx, tx.getSenderAddress().toString())
  }

  private async submit(tx: TypedTransaction, from: string): Promise<Hex> {
    const sender = from.toLowerCase() as Hex
    const nonce = await this.getNonce(sender, this.store.head)
    if (!this.automine && tx.nonce < nonce) throw rpcError(-32003, "nonce too low")
    if (!this.automine || tx.nonce > nonce) {
      let waiting = this.waiting.get(sender)
      if (!waiting) this.waiting.set(sender, (waiting = new Map()))
      const held = waiting.get(tx.nonce)
      if (held && !outbids(tx, held)) throw rpcError(-32003, "replacement transaction underpriced")
      waiting.set(tx.nonce, tx)
      return bytesToHex(tx.hash()) as Hex
    }
    const hash = await this.mine([tx])
    const waiting = this.waiting.get(sender)
    for (let nonce = tx.nonce + 1n; waiting?.has(nonce); nonce++) {
      const next = waiting.get(nonce)!
      waiting.delete(nonce)
      await this.mine([next])
    }
    return hash
  }

  async sendTransaction(
    request: CallRequest & {
      from: Hex
      nonce?: bigint
      maxFeePerGas?: bigint
      maxPriorityFeePerGas?: bigint
    },
  ): Promise<Hex> {
    const from = request.from.toLowerCase() as Hex
    const nonce = request.nonce ?? (await this.getNonce(from, this.store.head))
    const baseFee = this.nextBlockBaseFee()
    const gasLimit = request.gas ?? (await this.estimateGas(request, this.store.head))
    const data = {
      type: 2,
      chainId: this.common.chainId(),
      nonce,
      to: request.to ?? undefined,
      value: request.value ?? 0n,
      data: request.data ?? request.input ?? "0x",
      gasLimit,
      maxFeePerGas: request.maxFeePerGas ?? baseFee * 2n + 1_000_000_000n,
      maxPriorityFeePerGas: request.maxPriorityFeePerGas ?? 1_000_000_000n,
    }
    const keyIndex = this.devAddresses().findIndex((address) => address.toLowerCase() === from)
    if (keyIndex >= 0) {
      const tx = createTx(data, { common: this.common }).sign(hexToBytes(this.devKeys[keyIndex]))
      this.admit(tx, tx.serialize().length)
      return this.submit(tx, from)
    }
    if (!this.impersonated.has(from)) throw rpcError(-32000, `l1-sim: ${from} is not unlocked`)
    const tx = impersonate(
      createTx({ ...data, v: 0n, r: 1n, s: 1n }, { common: this.common, freeze: false }),
      from,
    )
    this.admit(tx, tx.serialize().length + 64)
    return this.submit(tx, from)
  }

  private admit(tx: TypedTransaction, size: number): void {
    if (tx.type !== 3 && size > MAX_TX_SIZE)
      throw rpcError(-32000, `oversized data: transaction size ${size}, limit ${MAX_TX_SIZE}`)
    if (tx.gasLimit > MAX_TX_GAS)
      throw rpcError(
        -32000,
        `transaction gas limit too high (cap: ${MAX_TX_GAS}, tx: ${tx.gasLimit})`,
      )
  }

  impersonate(address: Hex, on: boolean): void {
    if (on) this.impersonated.add(address.toLowerCase())
    else this.impersonated.delete(address.toLowerCase())
  }

  async mineEmpty(): Promise<void> {
    const ready: TypedTransaction[] = []
    for (const [sender, waiting] of this.waiting)
      for (let nonce = await this.getNonce(sender, this.store.head); waiting.has(nonce); nonce++) {
        ready.push(waiting.get(nonce)!)
        waiting.delete(nonce)
      }
    await this.mine(ready)
  }

  private nextTimestamp(): bigint {
    const parent = Number(this.head.header.timestamp)
    let next: number
    if (this.clock.nextTimestamp !== null) {
      next = this.clock.nextTimestamp
      this.clock.nextTimestamp = null
      this.clock.offset = next - this.now()
    } else if (this.clock.interval !== null) next = parent + this.clock.interval
    else next = this.now() + this.clock.offset
    return BigInt(Math.max(next, parent + 1))
  }

  setNextBlockTimestamp(timestamp: number): void {
    if (timestamp <= Number(this.head.header.timestamp))
      throw rpcError(-32602, `l1-sim: timestamp ${timestamp} is not after the head's`)
    this.clock.nextTimestamp = timestamp
  }

  increaseTime(seconds: number): number {
    this.clock.offset += seconds
    return this.clock.offset
  }

  setBlockTimestampInterval(seconds: number | null): void {
    this.clock.interval = seconds
  }

  setNextBlockBaseFee(fee: bigint): void {
    this.nextBaseFee = fee
  }

  nextBlockBaseFee(): bigint {
    return this.nextBaseFee ?? this.head.header.calcNextBaseFee()
  }

  private async mine(txs: TypedTransaction[]): Promise<Hex> {
    const parent = this.head
    const number = Number(parent.header.number) + 1
    const builder = await buildBlock(this.vm, {
      parentBlock: parent,
      headerData: {
        number: BigInt(number),
        timestamp: this.nextTimestamp(),
        baseFeePerGas: this.nextBlockBaseFee(),
        parentBeaconBlockRoot: ZERO32,
        coinbase: new Address(new Uint8Array(20)),
      },
      blockOpts: { putBlockIntoBlockchain: false, setHardfork: false },
    })
    const results: RunTxResult[] = []
    try {
      for (const tx of txs)
        results.push(await builder.addTransaction(tx, { skipHardForkValidation: true }))
    } catch (err) {
      await builder.revert()
      throw rpcError(-32000, err instanceof Error ? err.message : String(err))
    }
    const { block } = await builder.build()
    this.nextBaseFee = null
    this.store.seal(this.state.takePending())
    const blockHash = block.hash()
    const hashes: Hex[] = []
    let cumulative = 0n
    block.transactions.forEach((tx, index) => {
      const result = results[index]
      const hash = bytesToHex(tx.hash()) as Hex
      cumulative += result.totalGasSpent
      const baseFee = block.header.baseFeePerGas ?? 0n
      const effectiveGasPrice =
        "maxFeePerGas" in tx
          ? baseFee +
            minBig(
              (tx as { maxPriorityFeePerGas: bigint }).maxPriorityFeePerGas,
              tx.maxFeePerGas - baseFee,
            )
          : (tx as { gasPrice: bigint }).gasPrice
      this.txs.set(hash, {
        hash,
        blockNumber: number,
        index,
        from: tx.getSenderAddress().toString() as Hex,
        to: tx.to ? (tx.to.toString() as Hex) : null,
        contractAddress: result.createdAddress ? (result.createdAddress.toString() as Hex) : null,
        status: result.execResult.exceptionError ? 0 : 1,
        gasUsed: result.totalGasSpent,
        cumulativeGasUsed: cumulative,
        effectiveGasPrice,
        logsBloom: bytesToHex(result.bloom.bitvector) as Hex,
        type: tx.type,
        logs: (result.execResult.logs ?? []).map(([address, topics, data]) => ({
          address: bytesToHex(address) as Hex,
          topics: topics.map((topic) => bytesToHex(topic) as Hex),
          data: bytesToHex(data) as Hex,
        })),
      })
      hashes.push(hash)
    })
    void blockHash
    this.pushBlock(block, hashes)
    return hashes[0] ?? (bytesToHex(blockHash) as Hex)
  }

  async setBalance(address: Hex, balance: bigint): Promise<void> {
    await this.state.modifyAccountFields(createAddressFromString(address), { balance })
  }

  async setNonce(address: Hex, nonce: bigint): Promise<void> {
    await this.state.modifyAccountFields(createAddressFromString(address), { nonce })
  }

  async setCode(address: Hex, code: Hex): Promise<void> {
    await this.state.putCode(createAddressFromString(address), hexToBytes(code))
  }

  async setStorageAt(address: Hex, slot: bigint, value: Hex): Promise<void> {
    const target = createAddressFromString(address)
    if ((await this.state.getAccount(target)) === undefined)
      await this.state.putAccount(target, new Account())
    await this.state.putStorage(
      target,
      setLengthLeft(bigIntToBytes(slot), 32),
      stripZeros(hexToBytes(value)),
    )
  }

  async call(
    request: CallRequest,
    block: number,
    overrides: { state?: StateOverrides; block?: BlockOverrides } = {},
  ): Promise<CallOutcome> {
    const view = this.view(block)
    if (overrides.state) await applyStateOverrides(view, overrides.state)
    const { number, timestamp: time } = this.blocks[Math.min(block, this.store.head)].header
    const [outcome] = await this.runCalls(view, block, [request], {
      number,
      time,
      ...overrides.block,
    })
    return outcome
  }

  async runCalls(
    view: JournalStateManager,
    baseBlock: number,
    requests: CallRequest[],
    blockOverrides: BlockOverrides = {},
  ): Promise<CallOutcome[]> {
    const vm = await this.makeVM(view, { has: () => true })
    const parent = this.blocks[Math.min(baseBlock, this.store.head)].header
    const header = {
      number: blockOverrides.number ?? parent.number + 1n,
      timestamp: blockOverrides.time ?? parent.timestamp + 1n,
      gasLimit: blockOverrides.gasLimit ?? parent.gasLimit,
      baseFeePerGas: blockOverrides.baseFeePerGas ?? 0n,
      coinbase: blockOverrides.feeRecipient
        ? createAddressFromString(blockOverrides.feeRecipient)
        : undefined,
      excessBlobGas: 0n,
      blobGasUsed: 0n,
      parentBeaconBlockRoot: ZERO32,
      parentHash: this.blocks[Math.min(baseBlock, this.store.head)].hash(),
    }
    const block = createBlock({ header }, { common: this.common, setHardfork: false })
    const outcomes: CallOutcome[] = []
    for (const request of requests) {
      const from = (
        request.from ?? "0x0000000000000000000000000000000000000000"
      ).toLowerCase() as Hex
      const nonce = (await view.getAccount(createAddressFromString(from)))?.nonce ?? 0n
      const tx = impersonate(
        createTx(
          {
            type: 2,
            chainId: this.common.chainId(),
            nonce,
            to: request.to ?? undefined,
            value: request.value ?? 0n,
            data: request.data ?? request.input ?? "0x",
            gasLimit: request.gas ?? this.callGasCap(parent.gasLimit),
            maxFeePerGas: request.maxFeePerGas ?? request.gasPrice ?? header.baseFeePerGas,
            maxPriorityFeePerGas: minBig(
              request.maxPriorityFeePerGas ?? request.gasPrice ?? 0n,
              request.maxFeePerGas ?? request.gasPrice ?? header.baseFeePerGas,
            ),
            v: 0n,
            r: 1n,
            s: 1n,
          },
          { common: this.common, allowUnlimitedInitCodeSize: true, freeze: false },
        ),
        from,
      )
      try {
        const result = await runTx(vm, {
          tx,
          block,
          skipBalance: true,
          skipNonce: true,
          skipBlockGasLimitValidation: true,
          skipHardForkValidation: true,
        })
        const error = result.execResult.exceptionError
        outcomes.push({
          ok: !error,
          returnData: bytesToHex(result.execResult.returnValue) as Hex,
          gasUsed: result.totalGasSpent,
          gasRefund: result.gasRefund,
          logs: (result.execResult.logs ?? []).map(([address, topics, data]) => ({
            address: bytesToHex(address) as Hex,
            topics: topics.map((topic) => bytesToHex(topic) as Hex),
            data: bytesToHex(data) as Hex,
          })),
          error: error?.error,
        })
      } catch (err) {
        outcomes.push({ ok: false, returnData: "0x", gasUsed: 0n, logs: [], error: String(err) })
      }
    }
    return outcomes
  }

  private callGasCap(blockGasLimit: bigint): bigint {
    return minBig(blockGasLimit, MAX_TX_GAS)
  }

  async estimateGas(request: CallRequest, block: number, state?: StateOverrides): Promise<bigint> {
    const cap = this.callGasCap(this.head.header.gasLimit)
    const data = request.data ?? request.input ?? "0x"
    if (request.to && data === "0x" && (await this.getCode(request.to, block)) === "0x")
      return 21000n
    const run = (gas: bigint) => this.call({ ...request, gas }, block, { state })
    const outcome = await run(request.gas !== undefined ? minBig(request.gas, cap) : cap)
    if (!outcome.ok && process.env.L1SIM_DEBUG)
      console.log("[l1sim] estimateGas failed", request.to, outcome.error, outcome.returnData)
    if (!outcome.ok && outcome.error === "out of gas")
      throw rpcError(-32000, `gas required exceeds allowance (${cap})`)
    if (!outcome.ok) throw revertError(outcome)
    let hi = cap
    const optimistic = minBig(
      cap,
      ((outcome.gasUsed + (outcome.gasRefund ?? 0n) + 2300n) * 64n) / 63n,
    )
    if ((await run(optimistic)).ok) return optimistic
    let lo = optimistic
    while (hi - lo > 1n && ((hi - lo) * 1000n) / hi > 15n) {
      const mid = (lo + hi) / 2n
      if ((await run(mid)).ok) hi = mid
      else lo = mid
    }
    return hi
  }

  dump(): L1Snapshot {
    if (!isEmptyDiff(this.state.pending()))
      throw new Error("l1-sim: dump() would drop cheat-code writes no block has sealed; mine first")
    if (this.nextBaseFee !== null)
      throw new Error("l1-sim: dump() would drop the base fee set for the next block; mine first")
    if ([...this.waiting.values()].some((byNonce) => byNonce.size > 0))
      throw new Error("l1-sim: dump() would drop transactions waiting for an earlier nonce")
    return {
      version: 1,
      chainId: this.chainId,
      hardfork: this.common.hardfork(),
      devKeys: [...this.devKeys],
      clock: { ...this.clock },
      blocks: this.blocks.map((block) => bytesToHex(block.serialize()) as Hex),
      diffs: this.store.diffs.map(diffToJson),
      txs: [...this.txs.values()].map((tx) => ({
        ...tx,
        gasUsed: tx.gasUsed.toString(),
        cumulativeGasUsed: tx.cumulativeGasUsed.toString(),
        effectiveGasPrice: tx.effectiveGasPrice.toString(),
      })),
    }
  }

  static async load(
    snapshot: L1Snapshot,
    opts: Pick<L1ChainOptions, "now" | "source"> = {},
  ): Promise<L1Chain> {
    if (snapshot.version !== 1)
      throw new Error(`l1-sim: unknown snapshot version ${snapshot.version}`)
    const chain = new L1Chain({
      chainId: snapshot.chainId,
      hardfork: snapshot.hardfork as `${Hardfork}`,
      devKeys: snapshot.devKeys,
      ...opts,
    })
    chain.vm = await chain.makeVM(chain.state)
    chain.clock = { ...snapshot.clock }
    for (const diff of snapshot.diffs) chain.store.seal(diffFromJson(diff))
    const byBlock = new Map<number, Hex[]>()
    for (const tx of snapshot.txs) {
      const mined: MinedTx = {
        ...tx,
        gasUsed: BigInt(tx.gasUsed),
        cumulativeGasUsed: BigInt(tx.cumulativeGasUsed),
        effectiveGasPrice: BigInt(tx.effectiveGasPrice),
      }
      chain.txs.set(tx.hash, mined)
      const list = byBlock.get(tx.blockNumber) ?? []
      list[tx.index] = tx.hash
      byBlock.set(tx.blockNumber, list)
    }
    snapshot.blocks.forEach((rlp, number) => {
      const block = createBlockFromRLP(hexToBytes(rlp), {
        common: chain.common,
        setHardfork: false,
      })
      chain.pushBlock(block, byBlock.get(number) ?? [])
    })
    return chain
  }
}

function impersonate<T extends TypedTransaction>(tx: T, from: Hex): T {
  const sender = createAddressFromString(from)
  Object.defineProperty(tx, "getSenderAddress", { value: () => sender })
  Object.defineProperty(tx, "verifySignature", { value: () => true })
  return tx
}

export async function applyStateOverrides(
  view: JournalStateManager,
  overrides: StateOverrides,
): Promise<void> {
  for (const [address, override] of Object.entries(overrides)) {
    const target = createAddressFromString(address)
    if ((await view.getAccount(target)) === undefined) await view.putAccount(target, new Account())
    if (override.balance !== undefined)
      await view.modifyAccountFields(target, { balance: override.balance })
    if (override.nonce !== undefined)
      await view.modifyAccountFields(target, { nonce: override.nonce })
    if (override.code !== undefined) await view.putCode(target, hexToBytes(override.code))
    if (override.state) await view.clearStorage(target)
    for (const [slot, value] of Object.entries({ ...override.state, ...override.stateDiff }))
      await view.putStorage(
        target,
        setLengthLeft(hexToBytes(slot as Hex), 32),
        stripZeros(hexToBytes(value)),
      )
  }
}

function topicsMatch(topics: Hex[], filter: LogFilter["topics"]): boolean {
  if (!filter) return true
  return filter.every((want, i) => {
    if (want === null || want === undefined) return true
    const have = topics[i]?.toLowerCase()
    if (have === undefined) return false
    return Array.isArray(want)
      ? want.some((w) => w.toLowerCase() === have)
      : want.toLowerCase() === have
  })
}

function stripZeros(bytes: Uint8Array): Uint8Array {
  let i = 0
  while (i < bytes.length && bytes[i] === 0) i++
  return bytes.slice(i)
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b
}

export function rpcError(
  code: number,
  message: string,
  data?: Hex,
): Error & { code: number; data?: Hex } {
  return Object.assign(new Error(message), { code, data })
}

export function revertError(outcome: CallOutcome): Error {
  const reason = revertReason(outcome.returnData)
  return outcome.error === "revert"
    ? rpcError(
        3,
        reason === undefined ? "execution reverted" : `execution reverted: ${reason}`,
        outcome.returnData,
      )
    : rpcError(-32000, outcome.error ?? "execution failed")
}

function revertReason(data: Hex): string | undefined {
  if (!data.startsWith("0x08c379a0") || data.length < 10 + 128) return undefined
  const body = data.slice(10)
  const length = Number(BigInt(`0x${body.slice(64, 128)}`))
  const bytes = body.slice(128, 128 + length * 2)
  return Buffer.from(bytes, "hex").toString("utf8")
}

function outbids(next: TypedTransaction, held: TypedTransaction): boolean {
  const fees = (tx: TypedTransaction): [bigint, bigint] =>
    "maxFeePerGas" in tx
      ? [tx.maxFeePerGas, (tx as { maxPriorityFeePerGas: bigint }).maxPriorityFeePerGas]
      : [(tx as { gasPrice: bigint }).gasPrice, (tx as { gasPrice: bigint }).gasPrice]
  const [[fee, tip], [heldFee, heldTip]] = [fees(next), fees(held)]
  return fee * 10n >= heldFee * 11n && tip * 10n >= heldTip * 11n
}
