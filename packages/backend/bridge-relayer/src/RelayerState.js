/**
 * In-memory implementation of IRelayerStore.
 *
 * Intended for use in unit tests that do not need a running Postgres instance.
 * All methods return Promises so the interface is identical to PgRelayerStore.
 *
 * NOT suitable for production — state is lost on process restart.
 */
export class RelayerState {
    users = new Map(); // lowercase EOA → UserRegistration
    jobs = new Map(); // jobId → Job
    // ── User registrations ────────────────────────────────────────────────────
    async registerUser(user) {
        this.users.set(user.depositEOA.toLowerCase(), user);
    }
    async getUser(eoaAddress) {
        return this.users.get(eoaAddress.toLowerCase());
    }
    async listUsers() {
        return Array.from(this.users.values());
    }
    // ── Job store ─────────────────────────────────────────────────────────────
    async addJob(job) {
        this.jobs.set(job.id, { ...job });
    }
    async updateJob(id, updates) {
        const existing = this.jobs.get(id);
        if (existing) {
            Object.assign(existing, updates, { updatedAt: Date.now() });
        }
    }
    async getJob(id) {
        return this.jobs.get(id);
    }
    async findActiveWithdrawJob(l2TxHash) {
        const target = l2TxHash.toLowerCase();
        for (const job of this.jobs.values()) {
            if (job.type !== "withdraw")
                continue;
            if (job.status === "failed")
                continue;
            const params = job.params;
            if (params.l2TxHash && params.l2TxHash.toLowerCase() === target)
                return job;
        }
        return undefined;
    }
    async listJobs() {
        return Array.from(this.jobs.values());
    }
    // ── Lifecycle ─────────────────────────────────────────────────────────────
    async close() {
        // Nothing to release for the in-memory store.
    }
}
//# sourceMappingURL=RelayerState.js.map