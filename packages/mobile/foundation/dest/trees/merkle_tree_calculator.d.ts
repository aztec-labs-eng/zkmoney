import { MerkleTree } from './merkle_tree.js';
/**
 * Merkle tree calculator.
 */
export declare class MerkleTreeCalculator {
    private height;
    private zeroHashes;
    private hasher;
    private constructor();
    static create(height: number, zeroLeaf?: Buffer, hasher?: (left: Buffer, right: Buffer) => Promise<Buffer<ArrayBuffer>>): Promise<MerkleTreeCalculator>;
    computeTree(leaves?: Buffer[]): Promise<MerkleTree>;
    computeTreeRoot(leaves?: Buffer[]): Promise<Buffer>;
}
//# sourceMappingURL=merkle_tree_calculator.d.ts.map