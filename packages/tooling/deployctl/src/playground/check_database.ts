import { parameter, runPlaygroundCommand } from "./playground_common.ts"

runPlaygroundCommand(process.argv[2], (target) => {
  if (!parameter(target, `${target.ssmPrefix}/account-service/DATABASE_URL`)) {
    throw new Error("Playground database is missing; run deployctl infra deploy")
  }
  if (process.argv[3] === "--resolver") {
    if (
      !parameter(target, `${target.ssmPrefix}/facts/services/resolver-service/url`) ||
      !parameter(target, `${target.ssmPrefix}/resolver-service/DATABASE_URL`)
    ) {
      throw new Error("Playground resolver database is missing; deploy resolver preparation before its runtime")
    }
  }
})
