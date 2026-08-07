import { describe, expect, it, vi } from "vitest"
import type { Transaction } from "@obsidion/front-core"

// Chat assembly itself is covered in front-core (test/paymentsChat.test.ts).
// This suite pins the mobile wrapper: SwiftUI DTO typing and the bound L2
// explorer. `explorer.ts` pulls NETWORK from src/config (expo-device etc.) —
// stub the leaf so this stays node-runnable.
vi.mock("../../src/utils/explorer", () => ({
  l2ExplorerTxUrl: (hash: string) => `https://l2.example/tx/${hash}`,
}))

import {
  buildChatMessages,
  buildNativeContactPayload,
  type SelectedContact,
} from "../../src/utils/paymentsChat"
import type { NativeContactChatMessageDTO, NativeContactPayload } from "../../modules/native-ui"

const MARIA_ADDRESS = "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138"

const maria: SelectedContact = {
  id: "maria",
  name: "Maria Teixeira",
  tag: "maria",
  address: MARIA_ADDRESS,
  addressKind: "aztec-l2",
}

const l1Wallet: SelectedContact = {
  id: `l1:${MARIA_ADDRESS.toLowerCase()}`,
  name: "Maria Wallet",
  tag: "0x15b7...b4138",
  address: MARIA_ADDRESS,
  addressKind: "ethereum-l1",
}

describe("buildChatMessages (mobile wrapper)", () => {
  it("binds the L2 explorer for transfer links and types messages as the SwiftUI DTO", () => {
    const tx = {
      timestamp: 1_700_000_000_000,
      status: "success",
      txHash: "0xhash",
      action: "send",
      token: { amount: 5 } as any,
      to: MARIA_ADDRESS,
    } as unknown as Transaction
    const result: NativeContactChatMessageDTO[] = buildChatMessages(maria, {
      transactions: [tx],
    })
    expect(result).toEqual([
      expect.objectContaining({
        id: "0xhash",
        role: "sent-confirmed",
        amount: "-$5.00",
        explorerUrl: "https://l2.example/tx/0xhash",
      }),
    ])
  })
})

describe("buildNativeContactPayload", () => {
  const colors = (): [string, string] => ["#111111", "#222222"]

  it("formats L2 contact handles as zk.money tags", () => {
    const payload: NativeContactPayload | null = buildNativeContactPayload(maria, colors)
    expect(payload).toMatchObject({
      id: "maria",
      name: "Maria Teixeira",
      tag: "@maria.zk.money",
      address: MARIA_ADDRESS,
      addressKind: "aztec-l2",
      avatarColorHex: ["#111111", "#222222"],
    })
  })

  it("formats L1 contact handles as raw addresses", () => {
    expect(buildNativeContactPayload(l1Wallet, colors)).toMatchObject({
      id: `l1:${MARIA_ADDRESS.toLowerCase()}`,
      name: "Maria Wallet",
      tag: MARIA_ADDRESS,
      address: MARIA_ADDRESS,
      addressKind: "ethereum-l1",
    })
  })
})
