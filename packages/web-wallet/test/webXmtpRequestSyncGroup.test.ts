import { describe, expect, it, vi } from "vitest"
import { REQUEST_SYNC_GROUP_NAME, WebXmtpClient } from "../src/platform/xmtp/WebXmtpClient"

const OWN = "inbox-self"

function group(name: string, createdAtNs: bigint, members: string[]) {
  return {
    name,
    createdAtNs,
    members: vi.fn(async () => members.map((inboxId) => ({ inboxId }))),
    send: vi.fn(async () => `sent-${createdAtNs}`),
  }
}

function fixture(groups: ReturnType<typeof group>[]) {
  const created = group(REQUEST_SYNC_GROUP_NAME, 99n, [OWN])
  const conversations = {
    sync: vi.fn(async () => undefined),
    listGroups: vi.fn(async () => groups),
    createGroup: vi.fn(async () => created),
  }
  const client: WebXmtpClient = Object.assign(Object.create(WebXmtpClient.prototype), {
    client: { inboxId: OWN, conversations },
  })
  return { client, conversations, created }
}

const content = { version: 1 as const, requests: [{ id: "req-1" }] }

describe("WebXmtpClient.sendRequestSync", () => {
  it("posts to the oldest named group that holds only this inbox", async () => {
    const shared = group(REQUEST_SYNC_GROUP_NAME, 1n, [OWN, "inbox-other"])
    const newer = group(REQUEST_SYNC_GROUP_NAME, 3n, [OWN])
    const older = group(REQUEST_SYNC_GROUP_NAME, 2n, [OWN])
    const other = group("lunch", 0n, [OWN])
    const { client, conversations } = fixture([newer, shared, other, older])

    expect(await client.sendRequestSync(content)).toBe("sent-2")
    await client.sendRequestSync(content)

    expect(older.send).toHaveBeenCalledTimes(2)
    expect(newer.send).not.toHaveBeenCalled()
    expect(shared.send).not.toHaveBeenCalled()
    expect(conversations.createGroup).not.toHaveBeenCalled()
  })

  it("moves to an older group another device created at the same time", async () => {
    const mine = group(REQUEST_SYNC_GROUP_NAME, 5n, [OWN])
    const { client, conversations } = fixture([mine])
    await client.sendRequestSync(content)
    const theirs = group(REQUEST_SYNC_GROUP_NAME, 4n, [OWN])
    conversations.listGroups.mockResolvedValue([mine, theirs])

    await client.sendRequestSync(content)

    expect(mine.send).toHaveBeenCalledTimes(1)
    expect(theirs.send).toHaveBeenCalledTimes(1)
  })

  it("creates the self-group when none exists", async () => {
    const { client, conversations, created } = fixture([])

    await client.sendRequestSync(content)

    expect(conversations.createGroup).toHaveBeenCalledWith([], {
      groupName: REQUEST_SYNC_GROUP_NAME,
    })
    expect(created.send).toHaveBeenCalledTimes(1)
  })

  it("looks again after a failed lookup", async () => {
    const { client, conversations, created } = fixture([])
    conversations.listGroups.mockRejectedValueOnce(new Error("offline"))

    await expect(client.sendRequestSync(content)).rejects.toThrow("offline")
    await client.sendRequestSync(content)

    expect(created.send).toHaveBeenCalledTimes(1)
  })
})
