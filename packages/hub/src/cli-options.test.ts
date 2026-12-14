import { describe, expect, test } from "bun:test";
import { CLI_OPTIONS, parseCli } from "./cli-options.ts";

// The command line as parseArgs and the device commands' dash guard read it: both from one
// table (spike #155's `--key` was in one list and not the other, and became a positional).

describe("the CLI's options", () => {
  test("every option is an option in the device commands too, never a positional", () => {
    for (const [name, o] of Object.entries(CLI_OPTIONS)) {
      const argv = ["device", "update", "desk", "shrimp.bin", `--${name}`];
      if (o.type === "string") argv.push("v");
      const { values, positionals } = parseCli(argv);
      expect(positionals).toEqual(["device", "update", "desk", "shrimp.bin"]);
      expect(values[name as keyof typeof values]).toEqual(
        o.type === "string" ? ("multiple" in o ? ["v"] : "v") : true,
      );
    }
  });

  test("device update: its options, and an image whose name starts with a dash", () => {
    const { values, positionals } = parseCli([
      "device",
      "update",
      "desk",
      "-new.bin",
      "--manifest=-new.bin.manifest",
      "--allow-downgrade",
      "--release",
      "0.3.0",
      "--no-wait",
      "--port",
      "7976",
    ]);
    expect(positionals).toEqual(["device", "update", "desk", "-new.bin"]);
    expect(values).toMatchObject({
      manifest: "-new.bin.manifest",
      "allow-downgrade": true,
      release: "0.3.0",
      "no-wait": true,
      port: "7976",
    });
    // --manifest=… works too, and a flag left out is off.
    const two = parseCli(["device", "update", "desk", "a.bin", "--manifest=a.m"]);
    expect(two.values.manifest).toBe("a.m");
    expect(two.values["allow-downgrade"]).toBe(false);
  });

  test("an option the CLI does not have is a positional in a device command (so the usage shows)", () => {
    const { positionals } = parseCli(["device", "update", "desk", "a.bin", "--signing-key", "ab"]);
    expect(positionals).toEqual(["device", "update", "desk", "a.bin", "--signing-key", "ab"]);
    // Elsewhere it is an error, as before.
    expect(() => parseCli(["firmware", "sign", "a.bin", "--signing-key", "ab"])).toThrow();
  });

  test("firmware sign and verify", () => {
    const sign = parseCli([
      "firmware",
      "sign",
      "a.bin",
      "--order",
      "4",
      "--floor",
      "2",
      "--min-order",
      "1",
      "--out",
      "a.m",
    ]);
    expect(sign.positionals).toEqual(["firmware", "sign", "a.bin"]);
    expect(sign.values).toMatchObject({ order: "4", floor: "2", "min-order": "1", out: "a.m" });
    expect(parseCli(["firmware", "key", "--create"]).values.create).toBe(true);
    expect(parseCli(["firmware", "verify", "a.bin", "a.m"]).positionals).toEqual([
      "firmware",
      "verify",
      "a.bin",
      "a.m",
    ]);
  });

  test("the device commands' dash guard is as before: device add with a key that starts with -", () => {
    const key = "-AbC_dEf";
    expect(parseCli(["device", "add", "desk", key]).positionals).toEqual([
      "device",
      "add",
      "desk",
      key,
    ]);
    expect(parseCli(["device", "add", "--", "desk", key]).positionals).toEqual([
      "device",
      "add",
      "desk",
      key,
    ]);
  });
});
