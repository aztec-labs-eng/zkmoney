import { Fr } from '../fields/fields.js';
import type { IndexedTreeLeaf } from './index.js';
/**
 * An address to be inserted or checked in the protocol contract tree.
 */
export declare class TestLeaf implements IndexedTreeLeaf {
    /**
     * Address value.
     */
    address: Fr;
    constructor(
    /**
     * Address value.
     */
    address: Fr);
    getKey(): bigint;
    toBuffer(): Buffer;
    isEmpty(): boolean;
    updateTo(_another: TestLeaf): TestLeaf;
    static buildDummy(key: bigint): TestLeaf;
    static fromBuffer(buf: Buffer): TestLeaf;
}
//# sourceMappingURL=indexed_merkle_tree_calculator.test.d.ts.map