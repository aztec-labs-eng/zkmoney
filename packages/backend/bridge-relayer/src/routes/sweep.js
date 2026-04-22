import { Router } from "express";
import { randomUUID } from "crypto";
import { validateRequest } from "../validation/middleware.js";
import { sweepRequestSchema } from "../validation/schemas.js";
import { jobResponse, sendError } from "../utils.js";
import { createSweepWorker } from "../jobWorkers.js";
export function createSweepRouter(deps) {
    const { store, bridgeService, sweepQueue, feePaymentMethod } = deps;
    const router = Router();
    /**
     * POST /
     * Queue a stealth CREATE2 sweep+claim job. Returns jobId immediately.
     *
     * The deposit address was computed off-chain via CREATE2. This endpoint
     * deploys the StealthDeposit contract (constructor auto-sweeps) and
     * claims on L2 using stealth parameters.
     */
    router.post("/", validateRequest(sweepRequestSchema), async (req, res) => {
        const { salt, recipientHash, refundAddress, recipient, sharedSecret, stealthTag, nonce } = req.body;
        const jobId = randomUUID();
        const sweepParams = {
            salt,
            recipientHash,
            refundAddress,
            recipient,
            sharedSecret,
            stealthTag,
            nonce,
        };
        const job = {
            id: jobId,
            type: "sweep",
            status: "pending",
            params: sweepParams,
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        await store.addJob(job);
        sweepQueue.addJob(job);
        sweepQueue.enqueue(jobId, createSweepWorker(jobId, sweepParams, bridgeService, store, sweepQueue, feePaymentMethod));
        res.json({ jobId, status: "pending" });
    });
    /**
     * GET /:jobId
     * Poll sweep job status. Works for both regular and stealth sweep jobs.
     */
    router.get("/:jobId", async (req, res) => {
        const job = await store.getJob(req.params.jobId);
        if (!job) {
            sendError(res, 404, "Job not found");
            return;
        }
        res.json(jobResponse(job));
    });
    return router;
}
//# sourceMappingURL=sweep.js.map