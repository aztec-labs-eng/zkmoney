export function isZkProofClaimInput(proof) {
    if (typeof proof !== "object" || proof === null || !("zkProof" in proof))
        return false;
    const zk = proof.zkProof;
    return zk != null && typeof zk === "object";
}
//# sourceMappingURL=types.js.map