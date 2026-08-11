// The config contract every consumer shares: the profile schema and the fetch/resolve client.
// The service that SERVES these documents lives in packages/backend/config-service and imports
// this package like any other consumer.
export * from "./schema.js"
export * from "./client.js"
