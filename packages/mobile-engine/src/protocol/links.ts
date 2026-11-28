/**
 * Links that reach the app: a URL the phone opened the app with, or a scanned or pasted one. The
 * page reads each one and keeps a paylink's fragment, a bearer secret, in its own memory: the app
 * gets an id (docs/mobile/README.md, "Claiming a paylink").
 */

/** What a link that reached the app is. A paylink stays in the page: the app gets an id. */
export type OpenedLink =
  | { kind: "paylink"; id: string }
  | { kind: "pay"; tag: string }
  | { kind: "request" }
  | { kind: "connect" }
  | { kind: "unknown" }

export interface LinkRequests {
  /** Takes a URL the phone opened the app with, or a scanned or pasted one. Needs no account, never fails. */
  openLink: { params: { url: string }; result: OpenedLink }
  /** Drops the page's hold on a paylink the person closed or claimed. */
  closeLink: { params: { id: string }; result: null }
}
