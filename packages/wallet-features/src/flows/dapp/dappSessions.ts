/**
 * The connected dapp session, which is at most one. A new session ends the one before it, so no two
 * sessions share the wallet, and a message reaches an adapter only when it names the live session's
 * app. The wallet-sdk handler reads the app id from inside the decrypted message, so this is what
 * keeps one session from reaching another's adapter.
 */
export interface DappSession {
  sessionId: string
  appId: string
  origin: string
}

export class DappSessions<A extends { ended: AbortController }> {
  private live: { session: DappSession; adapter: A } | undefined

  current(): DappSession | undefined {
    return this.live?.session
  }

  /** Makes `session` the live one. The session it replaces is returned, its adapter stopped. */
  start(session: DappSession, adapter: A): DappSession | undefined {
    const replaced = this.live
    replaced?.adapter.ended.abort()
    this.live = { session, adapter }
    return replaced?.session
  }

  /** Ends the session `sessionId` if it is the live one, and says whether it was. */
  end(sessionId: string): boolean {
    if (this.live?.session.sessionId !== sessionId) return false
    this.live.adapter.ended.abort()
    this.live = undefined
    return true
  }

  /** The live session's adapter, for a message that names its app; none for any other app. */
  adapterFor(appId: string): A | undefined {
    return this.live?.session.appId === appId ? this.live.adapter : undefined
  }
}
