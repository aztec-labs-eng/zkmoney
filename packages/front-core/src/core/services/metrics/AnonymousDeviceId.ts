import { v4 as uuidv4 } from "uuid"

/**
 * Storage for the anonymous device id. Implementations MUST be backed by secure
 * storage (iOS Keychain on mobile); there is deliberately no insecure fallback —
 * a failing implementation throws and the metrics service fails closed.
 */
export interface IAnonymousDeviceIdStore {
  get(): Promise<string | null>
  set(id: string): Promise<void>
}

export const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * Read-or-create owner of the pseudonymous device-level measurement id (random
 * UUID v4, never derived from wallet/account/hardware data). Single-flighted so
 * concurrent callers persist exactly one id.
 */
export class AnonymousDeviceIdProvider {
  private pending: Promise<string> | null = null

  constructor(
    private readonly store: IAnonymousDeviceIdStore,
    private readonly generate: () => string = uuidv4,
  ) {}

  /** Throws when the secure store cannot be read or written (fail closed). */
  getId(): Promise<string> {
    if (!this.pending) {
      this.pending = this.loadOrCreate().catch((e) => {
        this.pending = null
        throw e
      })
    }
    return this.pending
  }

  private async loadOrCreate(): Promise<string> {
    const existing = await this.store.get()
    if (existing && UUID_V4_REGEX.test(existing)) return existing
    return this.persistFresh(null)
  }

  /** Replace with a fresh id, guaranteed to differ from the previous one. */
  async reset(): Promise<string> {
    const prev = await this.getId().catch(() => null)
    const next = await this.persistFresh(prev)
    this.pending = Promise.resolve(next)
    return next
  }

  private async persistFresh(mustDifferFrom: string | null): Promise<string> {
    let id = this.generate()
    // Guards a degenerate injected generator; a real UUID v4 collides never.
    for (let i = 0; i < 8 && id === mustDifferFrom; i++) id = this.generate()
    if (!UUID_V4_REGEX.test(id) || id === mustDifferFrom) {
      throw new Error("AnonymousDeviceIdProvider: generator did not produce a fresh v4 UUID")
    }
    await this.store.set(id)
    return id
  }
}
