import type { Fr } from '../../fields/index.js';
/**
 * Interface to represent a signature.
 */
export interface Signature {
    /**
     * Serializes to a buffer.
     * @returns A buffer.
     */
    toBuffer(): Buffer;
    /**
     * Serializes to an array of fields.
     * @returns Fields.
     */
    toFields(): Fr[];
}
//# sourceMappingURL=index.d.ts.map