/**
 * Unit tests for bridge-relayer domain error classes and classifyClaimError helper.
 */
import { describe, it, expect } from "vitest";
import { MessageAlreadyNullifiedError, SweepAlreadyDeployedError, ClaimTimeoutError, NullifierConflictError, classifyClaimError, AZTEC_ERROR_STRINGS, } from "../src/errors.js";
// ─── MessageAlreadyNullifiedError ────────────────────────────────────────────
describe("MessageAlreadyNullifiedError", () => {
    const HASH = "0xdeadbeef";
    it("sets message to a human-readable string containing the recipientHash", () => {
        const err = new MessageAlreadyNullifiedError(HASH);
        expect(err.message).toContain(HASH);
    });
    it("sets name to the class name", () => {
        const err = new MessageAlreadyNullifiedError(HASH);
        expect(err.name).toBe("MessageAlreadyNullifiedError");
    });
    it("exposes recipientHash on the instance", () => {
        const err = new MessageAlreadyNullifiedError(HASH);
        expect(err.recipientHash).toBe(HASH);
    });
    it("passes instanceof Error check", () => {
        const err = new MessageAlreadyNullifiedError(HASH);
        expect(err instanceof Error).toBe(true);
    });
    it("passes instanceof MessageAlreadyNullifiedError check", () => {
        const err = new MessageAlreadyNullifiedError(HASH);
        expect(err instanceof MessageAlreadyNullifiedError).toBe(true);
    });
});
// ─── SweepAlreadyDeployedError ───────────────────────────────────────────────
describe("SweepAlreadyDeployedError", () => {
    const ADDR = "0xcafe0000";
    it("sets message to a human-readable string containing the depositAddress", () => {
        const err = new SweepAlreadyDeployedError(ADDR);
        expect(err.message).toContain(ADDR);
    });
    it("sets name to the class name", () => {
        const err = new SweepAlreadyDeployedError(ADDR);
        expect(err.name).toBe("SweepAlreadyDeployedError");
    });
    it("exposes depositAddress on the instance", () => {
        const err = new SweepAlreadyDeployedError(ADDR);
        expect(err.depositAddress).toBe(ADDR);
    });
    it("passes instanceof Error check", () => {
        const err = new SweepAlreadyDeployedError(ADDR);
        expect(err instanceof Error).toBe(true);
    });
    it("passes instanceof SweepAlreadyDeployedError check", () => {
        const err = new SweepAlreadyDeployedError(ADDR);
        expect(err instanceof SweepAlreadyDeployedError).toBe(true);
    });
});
// ─── ClaimTimeoutError ───────────────────────────────────────────────────────
describe("ClaimTimeoutError", () => {
    it("sets message containing attempt and timeout", () => {
        const err = new ClaimTimeoutError(2, 300000);
        expect(err.message).toContain("2");
        expect(err.message).toContain("300000");
    });
    it("sets name to the class name", () => {
        const err = new ClaimTimeoutError(1, 60000);
        expect(err.name).toBe("ClaimTimeoutError");
    });
    it("exposes attempt and timeoutMs on the instance", () => {
        const err = new ClaimTimeoutError(3, 180000);
        expect(err.attempt).toBe(3);
        expect(err.timeoutMs).toBe(180000);
    });
    it("passes instanceof Error check", () => {
        const err = new ClaimTimeoutError(1, 0);
        expect(err instanceof Error).toBe(true);
    });
    it("passes instanceof ClaimTimeoutError check", () => {
        const err = new ClaimTimeoutError(1, 0);
        expect(err instanceof ClaimTimeoutError).toBe(true);
    });
});
// ─── NullifierConflictError ──────────────────────────────────────────────────
describe("NullifierConflictError", () => {
    it("sets message containing the attempt number", () => {
        const err = new NullifierConflictError(2);
        expect(err.message).toContain("2");
    });
    it("sets name to the class name", () => {
        const err = new NullifierConflictError(1);
        expect(err.name).toBe("NullifierConflictError");
    });
    it("exposes attempt on the instance", () => {
        const err = new NullifierConflictError(3);
        expect(err.attempt).toBe(3);
    });
    it("passes instanceof Error check", () => {
        const err = new NullifierConflictError(1);
        expect(err instanceof Error).toBe(true);
    });
    it("passes instanceof NullifierConflictError check", () => {
        const err = new NullifierConflictError(1);
        expect(err instanceof NullifierConflictError).toBe(true);
    });
});
// ─── instanceof distinguishability ──────────────────────────────────────────
describe("error class distinguishability", () => {
    it("MessageAlreadyNullifiedError is not instanceof SweepAlreadyDeployedError", () => {
        const err = new MessageAlreadyNullifiedError("0x");
        expect(err instanceof SweepAlreadyDeployedError).toBe(false);
    });
    it("ClaimTimeoutError is not instanceof NullifierConflictError", () => {
        const err = new ClaimTimeoutError(1, 0);
        expect(err instanceof NullifierConflictError).toBe(false);
    });
    it("NullifierConflictError is not instanceof ClaimTimeoutError", () => {
        const err = new NullifierConflictError(1);
        expect(err instanceof ClaimTimeoutError).toBe(false);
    });
    it("SweepAlreadyDeployedError is not instanceof MessageAlreadyNullifiedError", () => {
        const err = new SweepAlreadyDeployedError("0x");
        expect(err instanceof MessageAlreadyNullifiedError).toBe(false);
    });
});
// ─── classifyClaimError ──────────────────────────────────────────────────────
/**
 * Exact error strings from @aztec/aztec.js v4.1.0-rc.4.
 * If an SDK upgrade changes these strings, these tests will fail — that is
 * intentional so the change does not silently break production recovery logic.
 */
const SDK_ERROR_STRINGS = {
    MESSAGE_ALREADY_NULLIFIED: AZTEC_ERROR_STRINGS.MESSAGE_ALREADY_NULLIFIED,
    NULLIFIER_CONFLICT: AZTEC_ERROR_STRINGS.NULLIFIER_CONFLICT,
    TIMED_OUT: AZTEC_ERROR_STRINGS.TIMED_OUT,
};
describe("classifyClaimError", () => {
    describe("known Aztec SDK error strings", () => {
        it(`classifies '${SDK_ERROR_STRINGS.MESSAGE_ALREADY_NULLIFIED}' as MessageAlreadyNullifiedError`, () => {
            const raw = new Error(`${SDK_ERROR_STRINGS.MESSAGE_ALREADY_NULLIFIED} found in tree`);
            const classified = classifyClaimError(raw);
            expect(classified instanceof MessageAlreadyNullifiedError).toBe(true);
        });
        it(`classifies '${SDK_ERROR_STRINGS.NULLIFIER_CONFLICT}' as NullifierConflictError`, () => {
            const raw = new Error(`${SDK_ERROR_STRINGS.NULLIFIER_CONFLICT} with existing tx 0xdead. Minimum required fee: 1, got: 0`);
            const classified = classifyClaimError(raw, 2);
            expect(classified instanceof NullifierConflictError).toBe(true);
            expect(classified.attempt).toBe(2);
        });
        it(`classifies '${SDK_ERROR_STRINGS.TIMED_OUT}' as ClaimTimeoutError`, () => {
            const raw = new Error(`claim_private attempt 1 ${SDK_ERROR_STRINGS.TIMED_OUT} after 300000ms`);
            const classified = classifyClaimError(raw, 1, 300000);
            expect(classified instanceof ClaimTimeoutError).toBe(true);
            expect(classified.attempt).toBe(1);
            expect(classified.timeoutMs).toBe(300000);
        });
    });
    describe("unrecognised errors", () => {
        it("returns the original Error instance for an unrecognised message", () => {
            const raw = new Error("Something completely unexpected");
            const classified = classifyClaimError(raw);
            expect(classified).toBe(raw);
        });
        it("wraps a non-Error thrown value in a plain Error", () => {
            const classified = classifyClaimError("a bare string was thrown");
            expect(classified instanceof Error).toBe(true);
            expect(classified.message).toContain("a bare string was thrown");
        });
        it("is not instanceof any domain error class for unrecognised input", () => {
            const classified = classifyClaimError(new Error("unknown problem"));
            expect(classified instanceof MessageAlreadyNullifiedError).toBe(false);
            expect(classified instanceof SweepAlreadyDeployedError).toBe(false);
            expect(classified instanceof ClaimTimeoutError).toBe(false);
            expect(classified instanceof NullifierConflictError).toBe(false);
        });
    });
    describe("argument forwarding", () => {
        it("forwards attempt to NullifierConflictError", () => {
            const err = classifyClaimError(new Error(SDK_ERROR_STRINGS.NULLIFIER_CONFLICT), 3);
            expect(err.attempt).toBe(3);
        });
        it("forwards attempt and timeoutMs to ClaimTimeoutError", () => {
            const err = classifyClaimError(new Error(SDK_ERROR_STRINGS.TIMED_OUT), 2, 180000);
            expect(err.attempt).toBe(2);
            expect(err.timeoutMs).toBe(180000);
        });
    });
});
//# sourceMappingURL=errors.test.js.map