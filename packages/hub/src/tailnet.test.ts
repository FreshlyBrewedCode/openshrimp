import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tailnetListen } from "./config.ts";
import {
  checkTailnetLan,
  isShrimpNode,
  ownAddresses,
  runTailscale,
  tailscaleCli,
} from "./tailnet.ts";

// What the tailnet listener asks of Tailscale and how it reads the answers. The listener itself,
// with a stand-in for Tailscale, is in networks.test.ts.

const IP = "100.64.0.9";
const node = (extra: object = {}) => ({
  Node: { Tags: ["tag:shrimp"], Addresses: [`${IP}/32`, "fd7a:115c:a1e0::9/128"], ...extra },
  UserProfile: { LoginName: "tagged-devices" },
});

test("--tailnet takes a Tailscale IPv4 address and nothing else", () => {
  expect(tailnetListen(undefined, {})).toBeNull();
  expect(tailnetListen("100.64.0.1", {})).toEqual({ hostname: "100.64.0.1" });
  expect(tailnetListen("100.64.0.1:7979", {})).toEqual({ hostname: "100.64.0.1", port: 7979 });
  expect(tailnetListen(undefined, { OPENSHRIMP_TAILNET: "100.64.0.1" })).toEqual({
    hostname: "100.64.0.1",
  });
  for (const bad of [
    "",
    "0.0.0.0:7979",
    "::",
    "127.0.0.1",
    "192.0.2.10",
    "10.0.0.1:7979",
    "100.128.0.1",
    "100.100.100.100",
    "hub.example.ts.net",
    "100.64.0.1:0",
    "100.64.0.1:70000",
    "100.64.0.1:x",
  ])
    expect(() => tailnetListen(bad, {})).toThrow(/--tailnet/);
});

test("the LAN listener must stay off the tailnet address even on another port", () => {
  const at = { hostname: "100.64.0.1", port: 7970 };
  for (const hostname of [
    "0.0.0.0",
    "::",
    "0:0:0:0:0:0:0:0",
    "::ffff:0.0.0.0",
    "::ffff:6440:1",
    "::ffff:100.64.0.1",
    at.hostname,
  ]) {
    for (const port of [7970, 7979])
      expect(() => checkTailnetLan(at, { hostname, port })).toThrow(/separate LAN/);
  }
  checkTailnetLan(at, { hostname: "192.0.2.10" });
  checkTailnetLan(at, { hostname: "2001:db8::1" });
  checkTailnetLan(at, null);
});

describe("reading Tailscale's answers", () => {
  test("this machine's addresses, only while its backend runs", () => {
    const Self = { TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"] };
    expect(ownAddresses({ BackendState: "Running", Self })).toEqual(Self.TailscaleIPs);
    for (const s of [
      { BackendState: "Stopped", Self },
      { BackendState: "NeedsLogin", Self },
      { BackendState: "Running", Self: { TailscaleIPs: null } },
      { BackendState: "Running" },
      {},
      null,
    ])
      expect(ownAddresses(s)).toEqual([]);
  });

  test("a peer needs exactly tag:shrimp, its own address, and to be of this tailnet", () => {
    expect(isShrimpNode(node(), IP)).toBe(true);
    for (const bad of [
      node({ Tags: undefined }),
      node({ Tags: [] }),
      node({ Tags: "tag:shrimp" }),
      node({ Tags: ["tag:shrimps"] }),
      node({ Tags: ["tag:shrimp", "tag:server"] }),
      node({ Addresses: ["100.64.0.8/32"] }),
      node({ Addresses: undefined }),
      node({ Sharer: 42 }),
      { Node: null },
      {},
      null,
    ])
      expect(isShrimpNode(bad, IP)).toBe(false);
  });

  test("the command is asked without a shell, for the address alone", async () => {
    const calls: string[][] = [];
    const ts = tailscaleCli(async (args) => {
      calls.push(args);
      return JSON.stringify(node());
    });
    expect(await ts.isShrimp(IP)).toBe(true);
    await ts.addresses();
    expect(calls).toEqual([
      ["whois", "--json", IP],
      ["status", "--json", "--peers=false"],
    ]);
    await expect(tailscaleCli(async () => "peer not found").isShrimp(IP)).rejects.toThrow();
  });

  test("the program sees none of the hub's environment, and a hung or failed one is no answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osh-tailscale-"));
    const program = (body: string) => {
      const file = join(dir, "tailscale");
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    process.env.OSH_TEST_SECRET = "hidden";
    try {
      expect(await runTailscale(["a b"], program('echo "$1:$OSH_TEST_SECRET"'))).toBe("a b:\n");
      await expect(runTailscale([], program("echo '{}'; exit 1"))).rejects.toThrow("no answer");
      const began = Date.now();
      await expect(runTailscale([], program("exec sleep 5"), 100)).rejects.toThrow("no answer");
      expect(Date.now() - began).toBeLessThan(3000);
      await expect(runTailscale([], "")).rejects.toThrow("not installed");
    } finally {
      delete process.env.OSH_TEST_SECRET;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
