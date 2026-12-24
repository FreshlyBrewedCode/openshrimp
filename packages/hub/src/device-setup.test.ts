import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkPassword,
  crc32,
  forgetLine,
  hubUrl,
  parseStatus,
  reply,
  setupCommand,
  setupLine,
  wifiCommand,
  type SetupOptions,
  type WifiOptions,
} from "./device-setup.ts";
import { FakeShrimp } from "./fake-shrimp.ts";
import { findPorts, holders, openSerial, SerialError } from "./serial.ts";

// `device setup` against a fake shrimp on a pseudo-terminal: the real serial code (stty, the
// non-blocking fd), the real line format, the flow's questions answered by the test.

const linux = process.platform === "linux";
const HUB = "ws://192.0.2.10:7979/device";
const PASSWORD = "correct horse battery";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

function shrimp(...args: ConstructorParameters<typeof FakeShrimp>) {
  const s = new FakeShrimp(...args);
  cleanups.push(() => s.close());
  return s;
}

const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-setup-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

/** Runs the command with scripted answers; everything it says is kept. */
async function run(
  dev: FakeShrimp | null,
  answers: string[],
  secrets: string[],
  extra: Partial<SetupOptions> = {},
) {
  const lines: string[] = [];
  const asked: string[] = [];
  let paired = 0;
  const code = await setupCommand({
    ...(dev ? { serial: dev.path } : {}),
    hubLan: async () => HUB,
    ask: async (q) => {
      asked.push(q);
      return answers.length ? answers.shift()! : null;
    },
    askSecret: async (q) => {
      asked.push(q);
      return secrets.length ? secrets.shift()! : null;
    },
    pair: async () => {
      paired++;
      return 0;
    },
    out: (l) => lines.push(l),
    err: (l) => lines.push(`ERR ${l}`),
    lanAddresses: () => ["192.0.2.10"],
    waits: { status: 500, scan: 2000, accept: 2000, join: 3000, hub: 1500 },
    ...extra,
  });
  const text = lines.join("\n");
  return { code, text, asked, paired: () => paired };
}

describe("the line format", () => {
  test("CRC-32 is zlib's (the firmware's preview::crc32)", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  test("the setup line is byte for byte the firmware's reference (shrimp_core::setup::line)", () => {
    // The same vector as crates/shrimp-core/src/setup/tests.rs `the_cli_line_is_the_reference`.
    expect(setupLine({ wifi: { ssid: "Café ☕ =|", pass: "pass word =x" }, hub: HUB })).toBe(
      "setup ssid=436166c3a920e29895203d7c pass=7061737320776f7264203d78 hub=77733a2f2f3139322e302e322e31303a373937392f646576696365 crc=27503fc2",
    );
    expect(setupLine({ hub: "ws://h" })).toMatch(/^setup hub=77733a2f2f68 crc=[0-9a-f]{8}$/);
  });

  test("the forget line is the firmware's reference (shrimp_core::setup::forget_line)", () => {
    // The same vector as crates/shrimp-core/src/setup/tests.rs `the_forget_line_parses`.
    expect(forgetLine("Café ☕")).toBe("wifi-forget ssid=436166c3a920e29895 crc=94d38622");
  });

  test("replies are found inside log lines; the status reads back", () => {
    expect(reply("\x1b[0;32mI (5) x: hi\x1b[0mSETUP|joined")).toEqual(["joined"]);
    expect(reply("I (5) wifi: connected")).toBeNull();
    const s = parseStatus(
      reply(
        "SETUP|status|state=joined|ssid=486f6d65|pass=set|hub=ws://h:1/device|source=build|baked=yes|wifi=up|link=open|paired=yes|last=none",
      )!,
    );
    expect(s).toMatchObject({
      state: "joined",
      ssid: "Home",
      pass: "set",
      source: "build",
      paired: true,
    });
  });

  test("addresses and passwords are checked as the firmware checks them", () => {
    expect(hubUrl("192.0.2.10:7979")).toBe(HUB);
    expect(hubUrl("ws://192.0.2.10:7979/device")).toBe(HUB);
    expect(hubUrl("[2001:db8::1]:7979")).toBe("ws://[2001:db8::1]:7979/device");
    expect(hubUrl("0.0.0.0:7979", ["192.0.2.33"])).toBe("ws://192.0.2.33:7979/device");
    expect(hubUrl("0.0.0.0:7979", [])).toBeNull();
    expect(hubUrl("http://192.0.2.10/")).toBeNull();
    expect(hubUrl("a b")).toBeNull();
    expect(checkPassword("")).toBeNull();
    expect(checkPassword("1234567")).not.toBeNull();
    expect(checkPassword("x".repeat(63))).toBeNull();
    expect(checkPassword("x".repeat(64))).not.toBeNull();
    expect(checkPassword("ab".repeat(32))).toBeNull();
    expect(checkPassword("pässwört")).not.toBeNull();
  });
});

describe.skipIf(!linux)("device setup against a fake shrimp on a pty", () => {
  test("a new shrimp: the networks it sees, the password hidden, joined, the hub reached, then pairing", async () => {
    const dev = shrimp({
      "Home 5G": { pass: PASSWORD, rssi: -48 },
      "Café ☕": { pass: "", rssi: -70 },
    });
    const r = await run(dev, ["1", ""], [PASSWORD]);
    expect(r.code).toBe(0);
    expect(r.text).toContain("Wi-Fi  not set up");
    expect(r.text).toContain("1  Home 5G  (-48 dBm)");
    expect(r.text).toContain("Café ☕  (-70 dBm, open)");
    expect(r.text).toContain('Joined "Home 5G".');
    expect(r.text).toContain("The shrimp reached the hub.");
    expect(r.asked.some((q) => q.includes("[192.0.2.10:7979]"))).toBe(true);
    expect(dev.kept).toEqual({ ssid: "Home 5G", pass: PASSWORD, hub: HUB });
    expect(r.paired()).toBe(1);
    // The password crossed the cable once, hex encoded in one line, and was said nowhere.
    expect(r.text).not.toContain(PASSWORD);
    expect(r.text).not.toContain(Buffer.from(PASSWORD).toString("hex"));
    const carrying = dev.received.filter((l) => l.includes(Buffer.from(PASSWORD).toString("hex")));
    expect(carrying).toHaveLength(1);
    expect(dev.received).not.toContain(PASSWORD);
  });

  test("a wrong password: said clearly, asked again, and the right one joins", async () => {
    const dev = shrimp({ "Home 5G": { pass: PASSWORD, rssi: -48 } });
    const r = await run(dev, ["Home 5G", ""], ["wrong password", PASSWORD]);
    expect(r.code).toBe(0);
    expect(r.text).toContain('ERR The shrimp could not join "Home 5G": the password is wrong');
    expect(r.text).toContain("It is still waiting to be set up.");
    expect(dev.kept?.pass).toBe(PASSWORD);
    expect(r.text).not.toContain("wrong password");
  });

  test("a wrong password from a file ends the command; a configured shrimp keeps its Wi-Fi", async () => {
    const dir = tempDir();
    const file = join(dir, "pw");
    writeFileSync(file, "not the password\n", { mode: 0o600 });
    const old = { ssid: "Old", pass: "old password", hub: HUB };
    const dev = shrimp({ "Home 5G": { pass: PASSWORD, rssi: -48 } }, { ...old });
    const r = await run(dev, [], [], {
      ssid: "Home 5G",
      passwordFile: file,
      hub: "192.0.2.10:7979",
    });
    expect(r.code).toBe(1);
    expect(r.text).toContain("the password is wrong");
    expect(r.text).toContain("It keeps the Wi-Fi it had.");
    expect(dev.kept).toEqual(old);
    expect(r.asked).toEqual([]);
    expect(r.paired()).toBe(0);
  });

  test("a network the shrimp does not see", async () => {
    const dev = shrimp({});
    const r = await run(dev, ["Nowhere", ""], [PASSWORD]);
    expect(r.code).toBe(1);
    expect(r.text).toContain('does not see "Nowhere"');
    expect(r.text).toContain("2.4 GHz");
  });

  test("the hub not reachable from the shrimp's network: said, and the Wi-Fi is kept", async () => {
    const dev = shrimp({ "Home 5G": { pass: PASSWORD, rssi: -48 } });
    dev.hubReachable = false;
    const r = await run(dev, ["1", ""], [PASSWORD]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("is on Wi-Fi but did not reach the hub at 192.0.2.10:7979");
    expect(r.text).toContain("--keep-wifi --hub");
    expect(dev.kept?.ssid).toBe("Home 5G");
    expect(r.paired()).toBe(0);
  });

  test("a paired shrimp moves to new Wi-Fi without pairing again; --no-pair stops early", async () => {
    const dev = shrimp(
      { "New net": { pass: PASSWORD, rssi: -40 } },
      { ssid: "Old", pass: "old password", hub: HUB },
    );
    dev.paired = true;
    const r = await run(dev, ["New net", ""], [PASSWORD]);
    expect(r.code).toBe(0);
    expect(r.text).toContain('"Old" (password set), joined');
    expect(r.text).toContain("It is paired with a hub already");
    expect(r.paired()).toBe(0);
    dev.paired = false;
    const r2 = await run(dev, [], [], {
      ssid: "New net",
      hub: HUB,
      noPair: true,
      askSecret: async () => PASSWORD,
    });
    expect(r2.code).toBe(0);
    expect(r2.text).toContain("Next: openshrimp device pair");
    expect(r2.paired()).toBe(0);
  });

  test("--keep-wifi changes the hub's address alone; --status changes nothing", async () => {
    const dev = shrimp({}, { ssid: "Home", pass: PASSWORD, hub: HUB });
    dev.paired = true;
    const r = await run(dev, [], [], { keepWifi: true, hub: "192.0.2.77:7979" });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Hub address saved: 192.0.2.77:7979.");
    expect(dev.kept?.hub).toBe("ws://192.0.2.77:7979/device");
    const before = dev.received.length;
    const s = await run(dev, [], [], { statusOnly: true });
    expect(s.code).toBe(0);
    expect(s.text).toContain("hub    192.0.2.77:7979, connected, paired");
    expect(dev.received.slice(before).every((l) => l === "setup-status")).toBe(true);
  });

  test("a device that does not answer (old firmware, or not a shrimp)", async () => {
    const dev = shrimp({});
    dev.silent = true;
    const r = await run(dev, [], []);
    expect(r.code).toBe(1);
    expect(r.text).toContain("No answer from the device on");
    expect(r.text).toContain("Firmware from before device setup");
  });

  test("no device on the port, and a port held by another program", async () => {
    const r = await run(null, [], [], { serial: "/dev/openshrimp-no-such-port" });
    expect(r.code).toBe(1);
    expect(r.text).toContain("Nothing at /dev/openshrimp-no-such-port: is the shrimp plugged in");

    const dev = shrimp({});
    const holder = Bun.spawn(["sh", "-c", `exec 3<>${dev.path}; exec sleep 30`], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    cleanups.push(() => holder.kill());
    for (let i = 0; i < 100 && holders(dev.path).length === 0; i++) await Bun.sleep(10);
    const r2 = await run(dev, [], []);
    expect(r2.code).toBe(1);
    expect(r2.text).toMatch(/is in use by \S+ \(pid \d+\): close it/);
    expect(() => openSerial(dev.path)).toThrow(SerialError);
  });

  test("the whole CLI, as a script would run it: flags, a password file, temp dirs", async () => {
    const dev = shrimp({ "Home 5G": { pass: PASSWORD, rssi: -48 } });
    const dir = tempDir();
    const pw = join(dir, "pw");
    writeFileSync(pw, `${PASSWORD}\n`, { mode: 0o600 });
    const dirs = { c: join(dir, "c"), d: join(dir, "d"), s: join(dir, "s") };
    const p = Bun.spawn(
      [
        "bun",
        join(import.meta.dir, "cli.ts"),
        "device",
        "setup",
        "--port",
        dev.path,
        "--wifi-ssid",
        "Home 5G",
        "--wifi-password-file",
        pw,
        "--hub",
        "192.0.2.10:7979",
        "--no-pair",
      ],
      {
        env: {
          ...process.env,
          OPENSHRIMP_CONFIG_DIR: dirs.c,
          OPENSHRIMP_DATA_DIR: dirs.d,
          OPENSHRIMP_STATE_DIR: dirs.s,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain('Joined "Home 5G".');
    expect(out).toContain("Next: openshrimp device pair");
    expect(out + err).not.toContain(PASSWORD);
    expect(dev.kept).toEqual({ ssid: "Home 5G", pass: PASSWORD, hub: HUB });
  });
});

describe.skipIf(!linux)("the saved networks, against a fake shrimp on a pty", () => {
  const kept = { ssid: "Home 5G", pass: PASSWORD, hub: HUB };
  const saved = () => {
    const dev = shrimp({ "New net": { pass: PASSWORD, rssi: -40 } }, { ...kept });
    dev.others = [
      { ssid: "Office", pass: "office password" },
      { ssid: "Café ☕", pass: "" },
    ];
    return dev;
  };
  async function wifi(dev: FakeShrimp, o: Partial<WifiOptions> = {}) {
    const lines: string[] = [];
    const code = await wifiCommand({
      serial: dev.path,
      ask: async () => null,
      out: (l) => lines.push(l),
      err: (l) => lines.push(`ERR ${l}`),
      waits: { status: 500, accept: 2000 },
      ...o,
    });
    const text = lines.join("\n");
    for (const p of [PASSWORD, "office password"]) expect(text).not.toContain(p);
    return { code, text };
  }

  test("listed with the one in use; nothing sent that changes anything", async () => {
    const dev = saved();
    const r = await wifi(dev);
    expect(r).toEqual({
      code: 0,
      text: [
        "Saved Wi-Fi networks (3 of 8):",
        "  1  Office  (password set)",
        "  2  Café ☕  (open network)",
        "  3  Home 5G  (password set, joined)",
      ].join("\n"),
    });
    expect(dev.received).toEqual(["setup-status", "wifi-list"]);
    expect((await wifi(shrimp({}))).text).toContain("No saved Wi-Fi networks");
  });

  test("forgotten by name or from the list; the last one leaves it to be set up", async () => {
    const dev = saved();
    expect(await wifi(dev, { forget: "Café ☕" })).toEqual({ code: 0, text: 'Forgot "Café ☕".' });
    expect(dev.others).toEqual([{ ssid: "Office", pass: "office password" }]);
    const picked = await wifi(dev, { forget: null, ask: async () => "2" });
    expect(picked.text).toContain('Forgot "Home 5G".');
    expect(dev.kept?.ssid).toBe("Office");
    const last = await wifi(dev, { forget: "Office" });
    expect(last.text).toContain("waits to be set up again");
    expect(dev.kept).toBeNull();
  });

  test("an unknown name, no choice, a refused write and old firmware forget nothing", async () => {
    const dev = saved();
    const unknown = await wifi(dev, { forget: "office" });
    expect(unknown.code).toBe(1);
    expect(unknown.text).toContain('ERR The shrimp has no saved network "office".');
    for (const a of [null, "", "0", "4", "x"])
      expect((await wifi(dev, { forget: null, ask: async () => a })).code).toBe(1);
    expect(dev.received.some((l) => l.startsWith("wifi-forget"))).toBe(false);
    dev.readOnly = true;
    const refused = await wifi(dev, { forget: "Office" });
    expect(refused.code).toBe(1);
    expect(refused.text).toContain("could not save");
    dev.others = null;
    const old = await wifi(dev);
    expect(old.code).toBe(1);
    expect(old.text).toContain("keeps one Wi-Fi network only");
  });

  test("setup adds a network to the saved ones; a full shrimp says which command makes room", async () => {
    const dev = saved();
    const add = { ssid: "New net", hub: HUB, noPair: true, askSecret: async () => PASSWORD };
    const r = await run(dev, [], [], add);
    expect(r.code).toBe(0);
    expect(r.text).toContain('"Home 5G" (password set), joined, 2 more saved');
    expect(dev.others?.map((n) => n.ssid)).toEqual(["Office", "Café ☕", "Home 5G"]);

    dev.kept = { ...kept };
    dev.others = Array.from({ length: 7 }, (_, i) => ({ ssid: `net ${i}`, pass: "" }));
    const full = await run(dev, [], [], add);
    expect(full.code).toBe(1);
    expect(full.text).toContain("openshrimp device wifi forget");
    expect(dev.kept).toEqual(kept);
  });

  test("a network that joined but could not be saved is an error", async () => {
    const dev = shrimp({ "Home 5G": { pass: PASSWORD, rssi: -48 } });
    dev.readOnly = true;
    const r = await run(dev, ["1", ""], [PASSWORD]);
    expect(r.code).toBe(1);
    expect(r.text).toContain("could not save");
  });

  test("the whole CLI: device wifi, and forget with a path as --port", async () => {
    const dev = saved();
    const dir = tempDir();
    const cli = async (...args: string[]) => {
      const p = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), "device", "wifi", ...args], {
        env: {
          ...process.env,
          OPENSHRIMP_CONFIG_DIR: join(dir, "c"),
          OPENSHRIMP_DATA_DIR: join(dir, "d"),
          OPENSHRIMP_STATE_DIR: join(dir, "s"),
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      return { out, err, code };
    };
    const list = await cli("--serial", dev.path);
    expect(list).toMatchObject({ code: 0, err: "" });
    expect(list.out).toContain("3  Home 5G  (password set, joined)");
    const forgot = await cli("forget", "Office", "--port", dev.path);
    expect(forgot).toEqual({ code: 0, err: "", out: 'Forgot "Office".\n' });
    const wrong = await cli("forget", "Home", "5G", "--serial", dev.path);
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toContain("usage: openshrimp device");
    expect(dev.kept?.ssid).toBe("Home 5G");
  });
});

describe("finding the port", () => {
  test("Espressif's boards first, the others listed; macOS by name", () => {
    const root = tempDir();
    const sys = join(root, "sys");
    const usb = (name: string, vid: string, product: string) => {
      const dev = join(root, "devices", name);
      mkdirSync(join(dev, "1-1:1.0"), { recursive: true });
      writeFileSync(join(dev, "idVendor"), `${vid}\n`);
      writeFileSync(join(dev, "idProduct"), "1001\n");
      writeFileSync(join(dev, "product"), `${product}\n`);
      return join(dev, "1-1:1.0");
    };
    mkdirSync(join(sys, "ttyACM1"), { recursive: true });
    mkdirSync(join(sys, "ttyUSB0"), { recursive: true });
    mkdirSync(join(sys, "ttyS0"), { recursive: true });
    symlinkSync(usb("a", "303a", "USB JTAG/serial debug unit"), join(sys, "ttyACM1", "device"));
    symlinkSync(usb("b", "1a86", "USB Serial"), join(sys, "ttyUSB0", "device"));
    const found = findPorts({ sys, platform: "linux" });
    expect(found.map((p) => [p.path, p.espressif, p.product])).toEqual([
      ["/dev/ttyACM1", true, "USB JTAG/serial debug unit"],
      ["/dev/ttyUSB0", false, "USB Serial"],
    ]);
    const dev = join(root, "dev");
    mkdirSync(dev);
    for (const n of ["cu.usbmodem1101", "tty.usbmodem1101", "cu.Bluetooth"])
      writeFileSync(join(dev, n), "");
    expect(findPorts({ dev, platform: "darwin" }).map((p) => p.path)).toEqual([
      join(dev, "cu.usbmodem1101"),
    ]);
  });

  test("none, one, several: what the command says", async () => {
    const none = await run(null, [], [], { findPorts: () => [] });
    expect(none.code).toBe(1);
    expect(none.text).toContain("No shrimp found on USB");
    const other = await run(null, [], [], {
      findPorts: () => [
        {
          path: "/dev/ttyUSB0",
          vendorId: "1a86",
          productId: "7523",
          product: null,
          espressif: false,
        },
      ],
    });
    expect(other.text).toContain("No Espressif board on USB");
    expect(other.text).toContain("/dev/ttyUSB0  (USB 1a86:7523)");
    if (!linux) return;
    const dev = shrimp({}, { ssid: "Home", pass: PASSWORD, hub: HUB });
    const two = await run(null, ["2"], [], {
      statusOnly: true,
      findPorts: () => [
        {
          path: "/dev/openshrimp-fake-0",
          vendorId: "303a",
          productId: "1001",
          product: null,
          espressif: true,
        },
        { path: dev.path, vendorId: "303a", productId: "1001", product: null, espressif: true },
      ],
    });
    expect(two.text).toContain("More than one Espressif board");
    expect(two.code).toBe(0);
    expect(two.text).toContain(`Shrimp on ${dev.path}.`);
  });
});
