import assert from "node:assert/strict"
import { test } from "node:test"
import { rateLimitSubject } from "../dist/rate-limit/index.js"

test("IPv4 is its own subject", () => {
  assert.equal(rateLimitSubject("203.0.113.7"), "203.0.113.7")
  assert.equal(rateLimitSubject(" 203.0.113.7 "), "203.0.113.7")
})

test("IPv4-mapped IPv6 is the IPv4 it carries", () => {
  assert.equal(rateLimitSubject("::ffff:203.0.113.7"), "203.0.113.7")
  assert.equal(rateLimitSubject("::FFFF:cb00:7107"), "203.0.113.7")
  assert.equal(rateLimitSubject("0:0:0:0:0:ffff:203.0.113.7"), "203.0.113.7")
})

test("every address in one IPv6 /64 is one subject", () => {
  const subject = "2806:269:3486:2cb::/64"
  for (const address of [
    "2806:269:3486:2cb:55:f9d4:15d4:4167",
    "2806:269:3486:2cb:b479:57a1:bc71:e14f",
    "2806:0269:3486:02CB:b479::e14f",
    "[2806:269:3486:2cb::1]",
    "2806:269:3486:2cb::1%eth0",
  ]) {
    assert.equal(rateLimitSubject(address), subject, address)
  }
})

test("a neighboring /64 is a different subject", () => {
  assert.notEqual(
    rateLimitSubject("2806:269:3486:2cb::1"),
    rateLimitSubject("2806:269:3486:2cc::1"),
  )
})

test("compressed groups inside the prefix expand before it is cut", () => {
  assert.equal(rateLimitSubject("2001:db8::1"), "2001:db8:0:0::/64")
  assert.equal(rateLimitSubject("::1"), "0:0:0:0::/64")
  assert.equal(rateLimitSubject("::"), "0:0:0:0::/64")
  assert.equal(rateLimitSubject("2a01:4f8:261:38dc::2"), "2a01:4f8:261:38dc::/64")
})

test("an IPv4 tail on a non-mapped prefix stays IPv6", () => {
  assert.equal(rateLimitSubject("64:ff9b::203.0.113.7"), "64:ff9b:0:0::/64")
})

test("anything unparseable is returned unchanged", () => {
  for (const address of [
    "",
    "unknown",
    "256.0.0.1",
    "1.2.3",
    "2001:db8::1::2",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7::8",
    "2001:db8::g",
    "::ffff:300.0.0.1",
  ]) {
    assert.equal(rateLimitSubject(address), address, address)
  }
})
