/**
 * IUserStore — shared interface for user store implementations.
 *
 * Identity is anchored on the tagging public key (tpk_m), not the L2 address.
 * L2 addresses are per-rollup and mutable. Tags are global.
 */

// ── Data model ──────────────────────────────────────────────────────────────

/** Returned when resolving a tag to an L2 address on a specific rollup. */
export interface TagResolution {
  l2Address: string
  rollupId: string
  taggingPublicKey: string
  spendingPublicKey?: string
  viewingKeyNodeXpriv?: string
  refundBasePublicKey?: string
}

/** Returned when looking up a tag's status (without rollup context). */
export interface TagRecord {
  taggingPublicKey: string
  status: "active" | "retired"
  successor?: string
}

/** Returned when looking up a user by their L2 address. */
export interface OwnerRecord {
  userId: string
  tag: string
  previousTag?: string
  taggingPublicKey: string
  rollupId: string
  editCount: number
  registeredAt: number
}

// ── Store interface ─────────────────────────────────────────────────────────

export interface IUserStore {
  // ── Tag queries ─────────────────────────────────────────────────────────

  /** Look up a tag's status (active/retired/not found). Rollup-independent. */
  getTagStatus(tag: string): Promise<TagRecord | undefined>

  /** Resolve a tag to an L2 address on a specific rollup. */
  resolveTag(tag: string, rollupId: string): Promise<TagResolution | undefined>

  /** Check if a tag name has ever been used (active or retired). */
  hasTag(tag: string): Promise<boolean>

  // ── Owner queries ───────────────────────────────────────────────────────

  /** Look up a user by their current L2 address. */
  getByOwner(l2Address: string): Promise<OwnerRecord | undefined>

  /** Check if an L2 address is registered. */
  hasOwner(l2Address: string): Promise<boolean>

  // ── Mutations ─────────────────────────────────────────────────────────

  /** Register a new user with a tag and initial L2 binding. */
  register(
    tag: string,
    taggingPublicKey: string,
    l2Address: string,
    rollupId: string,
    opts?: {
      spendingPublicKey?: string
      viewingKeyNodeXpriv?: string
      refundBasePublicKey?: string
    },
  ): Promise<void>

  /** Rename a tag. Old tag is retired with a successor pointer. */
  updateTag(oldTag: string, newTag: string, taggingPublicKey: string): Promise<void>

  /** Register an L2 address on a new rollup (or update existing). */
  registerL2Address(taggingPublicKey: string, l2Address: string, rollupId: string): Promise<void>

  // ── Stats ─────────────────────────────────────────────────────────────

  /** Count of active tag bindings. */
  getCount(): Promise<number>
}
