import { parameter, runPlaygroundCommand } from "./playground_common.ts"

runPlaygroundCommand(process.argv[2], (target) => {
  if (!parameter(target, `${target.ssmPrefix}/account-service/DATABASE_URL`)) {
    throw new Error("Playground database is missing; run deployctl infra deploy")
  }
})
