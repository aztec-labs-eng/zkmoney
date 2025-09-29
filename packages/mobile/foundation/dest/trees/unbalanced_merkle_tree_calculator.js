import { serializeToBuffer } from '../serialize/index.js';
import { SiblingPath } from '../trees/index.js';
import { pedersenHash } from '../crypto/pedersen/index.js';
const indexToKeyHash = (level, index) => `${level}:${index}`;
/**
 * An ephemeral unbalanced Merkle tree implementation.
 * Follows the rollup implementation which greedily hashes pairs of nodes up the tree.
 * Remaining rightmost nodes are shifted up until they can be paired.
 */
export class UnbalancedMerkleTreeCalculator {
    maxDepth;
    hasher;
    // This map stores index and depth -> value
    cache = {};
    // This map stores value -> index and depth, since we have variable depth
    valueCache = {};
    size = 0n;
    root = Buffer.alloc(32);
    constructor(maxDepth, hasher) {
        this.maxDepth = maxDepth;
        this.hasher = hasher;
    }
    static create(height, hasher = async (left, right) => (await pedersenHash([left, right])).toBuffer()) {
        return new UnbalancedMerkleTreeCalculator(height, hasher);
    }
    /**
     * Returns the root of the tree.
     * @returns The root of the tree.
     */
    getRoot() {
        return this.root;
    }
    /**
     * Returns a sibling path for the element at the given index.
     * @param value - The value of the element.
     * @returns A sibling path for the element.
     * Note: The sibling path is an array of sibling hashes, with the lowest hash (leaf hash) first, and the highest hash last.
     */
    getSiblingPath(value) {
        const path = [];
        const [depth, _index] = this.valueCache[serializeToBuffer(value).toString('hex')].split(':');
        let level = parseInt(depth, 10);
        let index = BigInt(_index);
        while (level > 0) {
            const isRight = index & 0x01n;
            const key = indexToKeyHash(level, isRight ? index - 1n : index + 1n);
            const sibling = this.cache[key];
            path.push(sibling);
            level -= 1;
            index >>= 1n;
        }
        return Promise.resolve(new SiblingPath(parseInt(depth, 10), path));
    }
    /**
     * Appends the given leaves to the tree.
     * @param leaves - The leaves to append.
     * @returns Empty promise.
     */
    async appendLeaves(leaves) {
        if (this.size != BigInt(0)) {
            throw Error(`Can't re-append to an unbalanced tree. Current has ${this.size} leaves.`);
        }
        const root = await this.batchInsert(leaves);
        this.root = root;
        return Promise.resolve();
    }
    /**
     * Calculates root while adding leaves and nodes to the cache.
     * @param leaves - The leaves to append.
     * @returns Resulting root of the tree.
     */
    async batchInsert(_leaves) {
        // If we have an even number of leaves, hash them all in pairs
        // Otherwise, store the final leaf to be shifted up to the next odd sized level
        let [layerWidth, nodeToShift] = _leaves.length & 1
            ? [_leaves.length - 1, serializeToBuffer(_leaves[_leaves.length - 1])]
            : [_leaves.length, Buffer.alloc(0)];
        // Allocate this layer's leaves and init the next layer up
        let thisLayer = _leaves.slice(0, layerWidth).map(l => serializeToBuffer(l));
        let nextLayer = [];
        // Store the bottom level leaves
        thisLayer.forEach((leaf, i) => this.storeNode(leaf, this.maxDepth, BigInt(i)));
        for (let i = 0; i < this.maxDepth; i++) {
            for (let j = 0; j < layerWidth; j += 2) {
                // Store the hash of each pair one layer up
                nextLayer[j / 2] = await this.hasher(serializeToBuffer(thisLayer[j]), serializeToBuffer(thisLayer[j + 1]));
                this.storeNode(nextLayer[j / 2], this.maxDepth - i - 1, BigInt(j >> 1));
            }
            layerWidth /= 2;
            if (layerWidth & 1) {
                if (nodeToShift.length) {
                    // If the next layer has odd length, and we have a node that needs to be shifted up, add it here
                    nextLayer.push(serializeToBuffer(nodeToShift));
                    this.storeNode(nodeToShift, this.maxDepth - i - 1, BigInt((layerWidth * 2) >> 1));
                    layerWidth += 1;
                    nodeToShift = Buffer.alloc(0);
                }
                else {
                    // If we don't have a node waiting to be shifted, store the next layer's final node to be shifted
                    layerWidth -= 1;
                    nodeToShift = nextLayer[layerWidth];
                }
            }
            // reset the layers
            thisLayer = nextLayer;
            nextLayer = [];
        }
        this.size += BigInt(_leaves.length);
        // return the root
        return thisLayer[0];
    }
    storeNode(value, depth, index) {
        const key = indexToKeyHash(depth, index);
        this.cache[key] = value;
        this.valueCache[value.toString('hex')] = key;
    }
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidW5iYWxhbmNlZF9tZXJrbGVfdHJlZV9jYWxjdWxhdG9yLmpzIiwic291cmNlUm9vdCI6IiIsInNvdXJjZXMiOlsiLi4vLi4vc3JjL3RyZWVzL3VuYmFsYW5jZWRfbWVya2xlX3RyZWVfY2FsY3VsYXRvci50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFBQSxPQUFPLEVBQUUsaUJBQWlCLEVBQUUsTUFBTSx1QkFBdUIsQ0FBQztBQUUxRCxPQUFPLEVBQUUsV0FBVyxFQUFFLE1BQU0sbUJBQW1CLENBQUM7QUFFaEQsT0FBTyxFQUFFLFlBQVksRUFBRSxNQUFNLDZCQUE2QixDQUFDO0FBRTNELE1BQU0sY0FBYyxHQUFHLENBQUMsS0FBYSxFQUFFLEtBQWEsRUFBRSxFQUFFLENBQUMsR0FBRyxLQUFLLElBQUksS0FBSyxFQUFFLENBQUM7QUFFN0U7Ozs7R0FJRztBQUNILE1BQU0sT0FBTyw4QkFBOEI7SUFVL0I7SUFDQTtJQVZWLDJDQUEyQztJQUNuQyxLQUFLLEdBQThCLEVBQUUsQ0FBQztJQUM5Qyx5RUFBeUU7SUFDakUsVUFBVSxHQUE4QixFQUFFLENBQUM7SUFDekMsSUFBSSxHQUFXLEVBQUUsQ0FBQztJQUU1QixJQUFJLEdBQVcsTUFBTSxDQUFDLEtBQUssQ0FBQyxFQUFFLENBQUMsQ0FBQztJQUVoQyxZQUNVLFFBQWdCLEVBQ2hCLE1BQTJCO1FBRDNCLGFBQVEsR0FBUixRQUFRLENBQVE7UUFDaEIsV0FBTSxHQUFOLE1BQU0sQ0FBcUI7SUFDbEMsQ0FBQztJQUVKLE1BQU0sQ0FBQyxNQUFNLENBQ1gsTUFBYyxFQUNkLFNBQVMsS0FBSyxFQUFFLElBQVksRUFBRSxLQUFhLEVBQUUsRUFBRSxDQUM3QyxDQUFDLE1BQU0sWUFBWSxDQUFDLENBQUMsSUFBSSxFQUFFLEtBQUssQ0FBQyxDQUFDLENBQUMsQ0FBQyxRQUFRLEVBQXlCO1FBRXZFLE9BQU8sSUFBSSw4QkFBOEIsQ0FBQyxNQUFNLEVBQUUsTUFBTSxDQUFDLENBQUM7SUFDNUQsQ0FBQztJQUVEOzs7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