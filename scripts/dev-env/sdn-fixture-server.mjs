// Serves fixtures/sdn.xml so the sandbox relayer and resolver screen against a one-address list
// instead of downloading OFAC's 29MB SDN.XML, which they exit on when it is slow.
import { readFileSync } from "node:fs"
import { createServer } from "node:http"

const body = readFileSync(new URL("./fixtures/sdn.xml", import.meta.url))
const port = Number(process.env.SDN_FIXTURE_PORT ?? 5097)

createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/xml" })
  res.end(body)
}).listen(port, "127.0.0.1")
