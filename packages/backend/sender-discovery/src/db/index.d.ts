import * as schema from "./schema.js";
declare const pool: import("pg").Pool;
export declare const db: import("drizzle-orm/node-postgres").NodePgDatabase<typeof schema> & {
    $client: import("pg").Pool;
};
export { pool };
export declare function closeDatabase(): Promise<void>;
//# sourceMappingURL=index.d.ts.map