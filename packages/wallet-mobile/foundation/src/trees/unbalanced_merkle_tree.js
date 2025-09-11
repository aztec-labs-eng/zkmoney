import { padArrayEnd } from '../collection/array.js';
import { sha256Trunc } from '../crypto/sha256/index.js';
/**
 * Computes the merkle root for an unbalanced tree.
 *
 * @dev Adapted from unbalanced_tree.ts.
 * Calculates the tree upwards layer by layer until we reach the root.
 * The L1 calculation instead computes the tree from right to left (slightly cheaper gas).
 * TODO: A more thorough investigation of which method is cheaper, then use that method everywhere.
 */
export function computeUnbalancedMerkleRoot(leaves, emptyLeaf, hasher = sha256Trunc) {
    // Pad leaves to 2
    if (leaves.length < 2) {
        if (emptyLeaf === undefined) {
            throw new Error('Cannot compute a Merkle root with less than 2 leaves');
        }
        else {
            leaves = padArrayEnd(leaves, emptyLeaf, 2);
        }
    }
    const depth = Math.ceil(Math.log2(leaves.length));
    let [layerWidth, nodeToShift] = leaves.length & 1 ? [leaves.length - 1, leaves[leaves.length - 1]] : [leaves.length, Buffer.alloc(0)];
    // Allocate this layer's leaves and init the next layer up
    let thisLayer = leaves.slice(0, layerWidth);
    let nextLayer = [];
    for (let i = 0; i < depth; i++) {
        for (let j = 0; j < layerWidth; j += 2) {
            // Store the hash of each pair one layer up
            nextLayer[j / 2] = hasher(Buffer.concat([thisLayer[j], thisLayer[j + 1]]));
        }
        layerWidth /= 2;
        if (layerWidth & 1) {
            if (nodeToShift.length) {
                // If the next layer has odd length, and we have a node that needs to be shifted up, add it here
                nextLayer.push(nodeToShift);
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
    // return the root
    return thisLayer[0];
}
function getMaxBalancedTreeDepth(numLeaves) {
    return Math.floor(Math.log2(numLeaves));
}
function getMaxUnbalancedTreeDepth(numLeaves) {
    return Math.ceil(Math.log2(numLeaves));
}
function findPosition(rootLevel, leafLevel, numLeaves, indexOffset, targetIndex) {
    if (numLeaves <= 1) {
        // Single leaf.
        return { level: rootLevel, indexAtLevel: indexOffset };
    }
    // The largest balanced tree that can be created with the given number of leaves.
    const maxBalancedTreeDepth = getMaxBalancedTreeDepth(numLeaves);
    const numBalancedLeaves = 2 ** maxBalancedTreeDepth;
    const numRemainingLeaves = numLeaves - numBalancedLeaves;
    if (targetIndex < numBalancedLeaves) {
        // Target is in the balanced tree.
        // - If numRemainingLeaves is 0: this balanced tree is grown from the current root.
        // - If numRemainingLeaves is not 0: the remaining leaves will form another tree, which will become the right child of the root.
        //   And the balanced tree will be the left child of the root.
        //   There will be an extra level between the root of the balanced tree and the current root.
        const extraLevel = numRemainingLeaves ? 1 : 0;
        return { level: rootLevel + maxBalancedTreeDepth + extraLevel, indexAtLevel: indexOffset + targetIndex };
    }
    else {
        // Target is in the right branch.
        const rightBranchMaxLevel = getMaxUnbalancedTreeDepth(numRemainingLeaves);
        const shiftedUp = leafLevel - rootLevel - rightBranchMaxLevel - 1;
        const nextLeafLevel = leafLevel - shiftedUp;
        const newIndexOffset = (indexOffset + numBalancedLeaves) >> shiftedUp;
        const shiftedTargetIndex = targetIndex - numBalancedLeaves;
        return findPosition(rootLevel + 1, nextLeafLevel, numRemainingLeaves, newIndexOffset, shiftedTargetIndex);
    }
}
export function findLeafLevelAndIndex(numLeaves, leafIndex) {
    const maxLevel = getMaxUnbalancedTreeDepth(numLeaves);
    return findPosition(0, maxLevel, numLeaves, 0, leafIndex);
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoidW5iYWxhbmNlZF9tZXJrbGVfdHJlZS5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbInVuYmFsYW5jZWRfbWVya2xlX3RyZWUudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUEsT0FBTyxFQUFFLFdBQVcsRUFBRSxNQUFNLHdCQUF3QixDQUFDO0FBQ3JELE9BQU8sRUFBRSxXQUFXLEVBQUUsTUFBTSwyQkFBMkIsQ0FBQztBQUV4RDs7Ozs7OztHQU9HO0FBQ0gsTUFBTSxVQUFVLDJCQUEyQixDQUFDLE1BQWdCLEVBQUUsU0FBa0IsRUFBRSxNQUFNLEdBQUcsV0FBVztJQUNwRyxrQkFBa0I7SUFDbEIsSUFBSSxNQUFNLENBQUMsTUFBTSxHQUFHLENBQUMsRUFBRSxDQUFDO1FBQ3RCLElBQUksU0FBUyxLQUFLLFNBQVMsRUFBRSxDQUFDO1lBQzVCLE1BQU0sSUFBSSxLQUFLLENBQUMsc0RBQXNELENBQUMsQ0FBQztRQUMxRSxDQUFDO2FBQU0sQ0FBQztZQUNOLE1BQU0sR0FBRyxXQUFXLENBQUMsTUFBTSxFQUFFLFNBQVMsRUFBRSxDQUFDLENBQUMsQ0FBQztRQUM3QyxDQUFDO0lBQ0gsQ0FBQztJQUVELE1BQU0sS0FBSyxHQUFHLElBQUksQ0FBQyxJQUFJLENBQUMsSUFBSSxDQUFDLElBQUksQ0FBQyxNQUFNLENBQUMsTUFBTSxDQUFDLENBQUMsQ0FBQztJQUNsRCxJQUFJLENBQUMsVUFBVSxFQUFFLFdBQVcsQ0FBQyxHQUMzQixNQUFNLENBQUMsTUFBTSxHQUFHLENBQUMsQ0FBQyxDQUFDLENBQUMsQ0FBQyxNQUFNLENBQUMsTUFBTSxHQUFHLENBQUMsRUFBRSxNQUFNLENBQUMsTUFBTSxDQUFDLE1BQU0sR0FBRyxDQUFDLENBQUMsQ0FBQyxDQUFDLENBQUMsQ0FBQyxDQUFDLE1BQU0sQ0FBQyxNQUFNLEVBQUUsTUFBTSxDQUFDLEtBQUssQ0FBQyxDQUFDLENBQUMsQ0FBQyxDQUFDO0lBQ3hHLDBEQUEwRDtJQUMxRCxJQUFJLFNBQVMsR0FBRyxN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