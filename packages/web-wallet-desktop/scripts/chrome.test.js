"use strict"

const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")

const { buildChromeArguments } = require("../src/chrome")

const common = {
  hostname: "wallet.zk.money",
  localPort: 4443,
  spkiSha256: "spki",
  profilePath: "/tmp/profile",
  startPath: "/",
}

const flag = (args, name) => args.find((value) => value.startsWith(`${name}=`))

test("with Tor off, Chrome gets no proxy flags and only the wallet's MAP rule", () => {
  const args = buildChromeArguments(common)
  assert.equal(
    flag(args, "--host-resolver-rules"),
    "--host-resolver-rules=MAP wallet.zk.money:443 127.0.0.1:4443,EXCLUDE localhost",
  )
  assert.ok(!args.some((value) => /^--(proxy-|disable-quic|force-webrtc)/.test(value)))
})

test("with Tor on, everything but the wallet origin and loopback goes through Tor", () => {
  const args = buildChromeArguments({ ...common, torSocksPort: 9150 })
  assert.equal(flag(args, "--proxy-server"), "--proxy-server=socks5://127.0.0.1:9150")
  assert.equal(flag(args, "--proxy-bypass-list"), "--proxy-bypass-list=wallet.zk.money")
  assert.ok(args.includes("--disable-quic"))
  assert.ok(args.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"))
  // The wallet MAP comes first so it wins over the catch-all; the proxy's address stays resolvable.
  assert.equal(
    flag(args, "--host-resolver-rules"),
    "--host-resolver-rules=MAP wallet.zk.money:443 127.0.0.1:4443,MAP * ~NOTFOUND," +
      "EXCLUDE 127.0.0.1,EXCLUDE ::1,EXCLUDE localhost",
  )
  assert.deepEqual(
    args.filter((value) => value.startsWith("--disable-features=")),
    ["--disable-features=DnsOverHttps,MediaRouter"],
  )
  assert.ok(args.includes("--app=https://wallet.zk.money/"))
})

test("main.js passes the Tor port to every Chrome launch", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8")
  const launches = source.split("buildChromeArguments({").slice(1)
  assert.equal(launches.length, 2)
  for (const launch of launches) {
    assert.match(launch.slice(0, launch.indexOf("})")), /\btorSocksPort,/)
  }
})

test("with Tor on in localhost mode, loopback stays on the implicit bypass", () => {
  const args = buildChromeArguments({ ...common, hostname: "localhost", torSocksPort: 9150 })
  assert.equal(flag(args, "--proxy-server"), "--proxy-server=socks5://127.0.0.1:9150")
  assert.equal(flag(args, "--proxy-bypass-list"), undefined)
  assert.equal(
    flag(args, "--host-resolver-rules"),
    "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1,EXCLUDE ::1,EXCLUDE localhost",
  )
  assert.ok(args.includes("--app=https://localhost:4443/"))
})
