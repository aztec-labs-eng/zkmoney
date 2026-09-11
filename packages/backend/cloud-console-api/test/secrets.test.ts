import { afterEach, expect, it, vi } from "vitest"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { SsmDatabaseSecrets } from "../src/secrets.js"

const restore: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(restore.splice(0).map((close) => close()))
})
it("refreshes temporary role credentials and resolves only each environment's configured SSM parameter", async () => {
  let assumptions = 0
  let version = 1
  const requests: { role?: string; name?: string; authorization?: string }[] = []
  const server = createServer(async (req, res) => {
    let body = ""
    for await (const chunk of req) body += chunk
    const json = req.headers["content-type"]?.includes("json") ? JSON.parse(body) : undefined
    const query = new URLSearchParams(body)
    const role = json?.RoleArn ?? query.get("RoleArn")
    if (role) {
      assumptions++
      requests.push({ role })
      const credentials = {
        AccessKeyId: `ASIAFIXTURE${assumptions}`,
        SecretAccessKey: "fixture-secret",
        SessionToken: "fixture-token",
        Expiration: new Date(Date.now() + 60_000).toISOString(),
      }
      if (json) {
        res.setHeader("content-type", "application/x-amz-json-1.1")
        res.end(JSON.stringify({ Credentials: credentials }))
      } else {
        res.setHeader("content-type", "text/xml")
        res.end(
          `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleResult><Credentials>${Object.entries(
            credentials,
          )
            .map(([key, value]) => `<${key}>${value}</${key}>`)
            .join("")}</Credentials></AssumeRoleResult></AssumeRoleResponse>`,
        )
      }
    } else {
      requests.push({ name: json.Name, authorization: req.headers.authorization })
      res.setHeader("content-type", "application/x-amz-json-1.1")
      res.end(
        JSON.stringify({
          Parameter: {
            Name: json.Name,
            Version: version,
            Value: JSON.stringify({
              connectionString: "postgres://reader:fixture@db.internal/reports",
              ca: "fixture-ca",
            }),
          },
        }),
      )
    }
  })
  server.listen(0, "127.0.0.1")
  await new Promise<void>((done) => server.once("listening", done))
  restore.push(() => new Promise<void>((done) => server.close(() => done())))
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  vi.stubEnv("AWS_ENDPOINT_URL_STS", endpoint)
  vi.stubEnv("AWS_ENDPOINT_URL_SSM", endpoint)
  vi.stubEnv("AWS_ACCESS_KEY_ID", "AKIAFIXTURE")
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "fixture-master-secret")
  vi.stubEnv("AWS_EC2_METADATA_DISABLED", "true")
  const provider = new SsmDatabaseSecrets()
  try {
    const config = {
      id: "staging",
      label: "Staging",
      enabled: true,
      reportEnvironment: "staging" as const,
      region: "eu-west-2",
      parameter: "/readers/staging",
      roleArn: "arn:aws:iam::123456789012:role/cloud-console-reader",
    }
    expect((await provider.read(config)).version).toBe("1")
    const firstAssumptions = assumptions
    version = 2
    expect((await provider.read(config)).version).toBe("2")
    expect(assumptions).toBeGreaterThan(firstAssumptions)
    await provider.read({
      ...config,
      id: "production",
      parameter: "/readers/production",
      roleArn: "arn:aws:iam::210987654321:role/cloud-console-reader",
    })
    expect(requests.filter((request) => request.name).map((request) => request.name)).toEqual([
      "/readers/staging",
      "/readers/staging",
      "/readers/production",
    ])
    expect(
      requests
        .filter((request) => request.name)
        .every((request) => request.authorization?.includes("Credential=ASIAFIXTURE")),
    ).toBe(true)
    expect(
      requests.some(
        (request) => request.role === "arn:aws:iam::210987654321:role/cloud-console-reader",
      ),
    ).toBe(true)
  } finally {
    provider.close()
  }
})
