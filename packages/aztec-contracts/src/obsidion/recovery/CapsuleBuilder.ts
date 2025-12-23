import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Capsule } from "@aztec/stdlib/tx"

/**
 * Builder for creating recovery capsules with automatic slot management.
 *
 * Capsules are read-only data passed to contracts through oracles during transaction execution.
 * This builder manages slot allocation and provides a clean API for constructing nested capsule structures.
 *
 * Example usage:
 * ```ts
 * const builder = new CapsuleBuilder(moduleAddress, MPK_JWT_CAPSULE_SLOT)
 * const mpkSlot = builder.addCapsule([mpkPreimage])
 * const jwtSlot = builder.addCapsule(jwtFields)
 * const baseSlot = builder.addPointerCapsule([mpkSlot, jwtSlot])
 * const capsules = builder.build()
 * // baseSlot goes in the auth witness
 * ```
 */
export class CapsuleBuilder {
  private capsules: Capsule[] = []
  private nextSlot: bigint

  /**
   * Create a new CapsuleBuilder.
   *
   * @param contractAddress - The contract address that will consume these capsules
   * @param baseSlot - Starting slot number for allocation (default: 0)
   */
  constructor(private contractAddress: AztecAddress, baseSlot: bigint = 0n) {
    this.nextSlot = baseSlot
  }

  /**
   * Add a capsule with the given data and return its slot.
   *
   * @param data - Field array to store in the capsule
   * @returns The slot where this capsule is stored (use for referencing)
   */
  addCapsule(data: Fr[]): Fr {
    const slot = new Fr(this.nextSlot++)
    this.capsules.push(new Capsule(this.contractAddress, slot, data))
    return slot
  }

  /**
   * Add a pointer capsule that references other capsule slots.
   *
   * This is useful for creating indirection where a base capsule contains
   * the slots of nested capsules that hold the actual data.
   *
   * @param slots - Array of slots to reference
   * @returns The slot where this pointer capsule is stored
   */
  addPointerCapsule(slots: Fr[]): Fr {
    return this.addCapsule(slots)
  }

  /**
   * Add a capsule at a specific slot (for cases where slot must be predetermined).
   *
   * Note: This does NOT update the internal slot counter. Use with caution.
   *
   * @param slot - The specific slot to use
   * @param data - Field array to store in the capsule
   */
  addCapsuleAtSlot(slot: Fr, data: Fr[]): void {
    this.capsules.push(new Capsule(this.contractAddress, slot, data))
  }

  /**
   * Get all built capsules.
   *
   * @returns Array of Capsule objects ready for transaction inclusion
   */
  build(): Capsule[] {
    return this.capsules
  }

  /**
   * Get the current slot counter (useful for debugging or manual allocation).
   */
  getCurrentSlot(): bigint {
    return this.nextSlot
  }

  /**
   * Reset the builder to start fresh.
   */
  reset(baseSlot?: bigint): void {
    this.capsules = []
    this.nextSlot = baseSlot ?? 0n
  }
}
