/**
 * Tag Update Endpoint
 *
 * PUT /update-tag — renames a tag. The old tag is retired with a successor pointer.
 * Auth: Schnorr signature over (oldTag, newTag, l2Address) using the owner's tagging key.
 */
import { Router } from "express";
import { Point } from "@aztec/foundation/curves/grumpkin";
import { computeUpdateMessage, verifyTagSignature, SchnorrSignature, } from "../utils/schnorrAuth.js";
import { validateRequest } from "../middleware/validation.js";
import { updateTagSchema } from "../validation/updateTagSchema.js";
// ── Route Handler ───────────────────────────────────────────────────────────
export function createUpdateTagRouter(userStore, appAttestVerifier, appAttestStore, config) {
    const router = Router();
    router.put("/", validateRequest(updateTagSchema, "body"), async (req, res) => {
        try {
            const { oldTag: normalizedOldTag, newTag: normalizedNewTag, l2Address, signature, attestAssertion, keyId, } = req.body;
            // ── Look up owner by L2 address ───────────────────────────────────
            const owner = await userStore.getByOwner(l2Address);
            if (!owner) {
                res.status(404).json({ error: "No tag found for this account" });
                return;
            }
            // ── Reconstruct auth message and verify signature ─────────────────
            if (!config.IS_TEST_MODE) {
                const msg = computeUpdateMessage(normalizedOldTag, normalizedNewTag, l2Address);
                let sig;
                try {
                    sig = SchnorrSignature.fromString(signature);
                }
                catch (err) {
                    res.status(400).json({
                        error: `Invalid signature format: ${err instanceof Error ? err.message : String(err)}`,
                    });
                    return;
                }
                let pubKey;
                try {
                    pubKey = Point.fromString(owner.taggingPublicKey);
                }
                catch (err) {
                    res.status(400).json({
                        error: `Invalid taggingPublicKey: ${err instanceof Error ? err.message : String(err)}`,
                    });
                    return;
                }
                const valid = await verifyTagSignature(msg, pubKey, sig);
                if (!valid) {
                    res.status(401).json({ error: "Invalid signature" });
                    return;
                }
            }
            // ── App Attest verification ───────────────────────────────────────
            if (config.APP_ATTEST_ENABLED) {
                const accountAttested = await appAttestStore.hasTaggingKey(owner.taggingPublicKey);
                if (accountAttested) {
                    if (!attestAssertion || !keyId) {
                        res.status(400).json({ error: "App Attest assertion required for attested accounts" });
                        return;
                    }
                    const msg = computeUpdateMessage(normalizedOldTag, normalizedNewTag, l2Address);
                    const attestValid = await appAttestVerifier.verifyAssertion(attestAssertion, msg.toString("hex"), keyId);
                    if (!attestValid) {
                        res.status(401).json({ error: "Invalid App Attest assertion" });
                        return;
                    }
                    console.log("[updateTag] App Attest assertion verified for keyId:", keyId);
                }
            }
            // ── Update ────────────────────────────────────────────────────────
            try {
                await userStore.updateTag(normalizedOldTag, normalizedNewTag, owner.taggingPublicKey);
            }
            catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                if (message === "tag does not belong to this account" ||
                    message === "edit limit reached") {
                    res.status(403).json({ error: message });
                    return;
                }
                if (message === "tag already taken") {
                    res.status(409).json({ error: message });
                    return;
                }
                throw err;
            }
            res.json({ oldTag: normalizedOldTag, newTag: normalizedNewTag });
        }
        catch (err) {
            console.error("[PUT /update-tag] error:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
        }
    });
    return router;
}
//# sourceMappingURL=updateTag.js.map