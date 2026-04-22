/**
 * Seed test tags for development.
 *
 * Registers "maria" and "theo" as tags pointing at the current mobile account's
 * L2 address so that "send to maria"/"send to theo" resolves to yourself and
 * the note is discoverable on your own PXE.
 *
 * Usage:
 *   tsx scripts/seed-test-tags.ts
 *
 * Override the recipient L2 address / server URL via env:
 *   L2_ADDRESS=0x... SERVER_URL=http://localhost:5030 tsx scripts/seed-test-tags.ts
 */
export {};
//# sourceMappingURL=seed-test-tags.d.ts.map