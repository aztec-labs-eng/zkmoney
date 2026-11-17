/** Universal links: the page says what a link that opened the app is, and keeps none of it. */

/**
 * What a universal link that opened the app is. Its fragment can be a bearer secret, so the reply
 * carries none of the link.
 */
export interface OpenedLink {
  /**
   * A paylink, on `/link` or `/p`; a request, on `/request`, `/r` or a payee's `/pay/<tag>`; a
   * link that adds its sharer as a contact; or none the wallet makes.
   */
  kind: "paylink" | "request" | "connect" | "unknown"
}

export interface LinkRequests {
  /** Reads a link the phone opened the app with. It needs no account, and never fails. */
  openLink: { params: { url: string }; result: OpenedLink }
}
