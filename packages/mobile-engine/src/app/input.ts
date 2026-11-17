import { classifyInput } from "@obsidion/front-core"
import type { InputDestination } from "../protocol"
import type { OpenedAccount } from "./engine"

/** The signed-in account a text is read against: its name, its address and the contacts it lists. */
export type InputAccount = Pick<OpenedAccount, "address" | "tag" | "contacts">

/**
 * What a pasted, scanned or tapped text opens, by front-core's rule for the web wallet's scanner.
 * Without an account it reads the text alone. The reply holds no fragment of the text.
 */
export async function inputDestination(
  text: string,
  account: InputAccount | undefined,
): Promise<InputDestination> {
  const destination = await classifyInput(text, {
    ...(account && {
      ownL2Address: account.address,
      ...(account.tag && { ownTag: account.tag }),
    }),
    contacts: account?.contacts.list.get().all ?? [],
  })
  switch (destination.kind) {
    case "paylink":
    case "request":
    case "connect":
      return { kind: destination.kind }
    case "pay":
      return { kind: "pay", tag: destination.tag, request: destination.fragment !== undefined }
    case "contact":
      return { kind: "contact", tag: destination.contact.tag }
    case "search":
      return { kind: "search", tag: destination.tag }
    case "error":
      return { kind: "error", reason: destination.reason }
  }
}
