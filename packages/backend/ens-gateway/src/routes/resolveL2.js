/**
 * L2 Address Resolution Endpoint
 *
 * GET /resolve-l2/:tag?rollup=<id> — resolves a tag to its L2 address on a specific rollup.
 * Returns 404 for unknown tags or if the user has no address on the requested rollup.
 * Returns 410 for retired tags.
 */
import { Router } from "express";
import { validateRequest } from "../middleware/validation.js";
import { resolveL2ParamsSchema } from "../validation/resolveL2Schema.js";
// ── Route Handler ───────────────────────────────────────────────────────────
export function createResolveL2Router(userStore) {
    const router = Router();
    router.get("/:tag", validateRequest(resolveL2ParamsSchema, "params"), async (req, res) => {
        try {
            const tag = req.params.tag;
            const rollupId = req.query.rollup;
            if (!rollupId || rollupId.length > 128) {
                res.status(400).json({ error: "Missing or invalid query parameter: rollup" });
                return;
            }
            // First check if the tag exists at all (active or retired)
            const tagStatus = await userStore.getTagStatus(tag);
            if (!tagStatus) {
                res.status(404).json({ error: "tag not found" });
                return;
            }
            if (tagStatus.status === "retired") {
                res.status(410).json({ error: "tag retired", successor: tagStatus.successor });
                return;
            }
            // Tag is active — resolve to L2 address on the requested rollup
            const resolution = await userStore.resolveTag(tag, rollupId);
            if (!resolution) {
                res.status(404).json({ error: "user has no address on this rollup" });
                return;
            }
            res.json({
                l2Address: resolution.l2Address,
                rollupId: resolution.rollupId,
                taggingPublicKey: resolution.taggingPublicKey,
            });
        }
        catch (err) {
            console.error("[GET /resolve-l2/:tag] error:", err);
            res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
        }
    });
    return router;
}
//# sourceMappingURL=resolveL2.js.map