import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanUp, publish, type GitHub, type Release } from "./publish.ts";

/** What happens to one call that publishes: done but the answer lost, not done, or refused. */
type Patch = "lost" | "down" | "refused" | "limited";

/** A GitHub with one release at most; its list of releases always lags (empty), as it may. */
function fakeGitHub(
  o: {
    failUpload?: string;
    hiddenReads?: number;
    wrongUploads?: boolean;
    patch?: Patch[];
  } = {},
) {
  const seen: string[] = [];
  let hidden = o.hiddenReads ?? 0;
  let release: Record<string, unknown> | null = null;
  const assets = new Map<string, number>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);
      seen.push(`${req.method} ${url.pathname}${url.search}`);
      if (req.headers.get("authorization") !== "Bearer t") return new Response("", { status: 401 });
      const base = `http://127.0.0.1:${server.port}`;
      if (url.pathname === "/api/repos/o/r/releases") {
        if (req.method === "GET") return Response.json([]);
        release = { ...((await req.json()) as object), id: 7 };
        const host = o.wrongUploads ? "http://elsewhere.invalid" : `${base}/uploads`;
        return Response.json(
          {
            ...release,
            upload_url: `${host}/repos/o/r/releases/7/assets{?name,label}`,
          },
          { status: 201 },
        );
      }
      if (url.pathname === "/uploads/repos/o/r/releases/7/assets") {
        const name = url.searchParams.get("name")!;
        if (name === o.failUpload) return Response.json({ message: "no" }, { status: 502 });
        assets.set(name, (await req.arrayBuffer()).byteLength);
        return Response.json({ name, state: "uploaded", size: assets.get(name) }, { status: 201 });
      }
      if (url.pathname !== "/api/repos/o/r/releases/7" || !release)
        return Response.json({ message: "Not Found" }, { status: 404 });
      if (req.method === "PATCH") {
        const what = o.patch?.shift();
        if (what === "refused") return Response.json({ message: "no" }, { status: 422 });
        if (what === "limited") return Response.json({ message: "slow" }, { status: 429 });
        if (what === "down") return new Response("", { status: 502 });
        release = { ...release, ...((await req.json()) as object) };
        return what === "lost" ? new Response("", { status: 502 }) : Response.json(release);
      }
      if (hidden-- > 0) return Response.json({ message: "Not Found" }, { status: 404 });
      if (req.method === "DELETE") {
        release = null;
        return new Response(null, { status: 204 });
      }
      return Response.json(release);
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  const gh: GitHub = {
    api: `${base}/api`,
    uploads: `${base}/uploads`,
    token: "t",
    pauseMs: 1,
  };
  return {
    gh,
    seen,
    assets,
    release: () => release,
    stop: () => server.stop(true),
  };
}

const open: (() => void)[] = [];
afterEach(() => {
  for (const f of open.splice(0)) f();
});

function setup(o: Parameters<typeof fakeGitHub>[0] = {}, kind: Release["kind"] = "prerelease") {
  const dir = mkdtempSync(join(tmpdir(), "publish-"));
  const fake = fakeGitHub(o);
  open.push(() => {
    void fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const files = ["release.json", "a+b.bin"].map((n) => join(dir, n));
  writeFileSync(files[0]!, "{}");
  writeFileSync(files[1]!, new Uint8Array(1000));
  const rel: Release = {
    repository: "o/r",
    tag: "v0.4.0-pre.1",
    target: "c0ffee",
    title: "T",
    notes: "N",
    kind,
    files,
  };
  return { ...fake, rel, id: join(dir, "draft-id") };
}

describe("publishing a release", () => {
  test("a draft, every file, then published by the id the draft was made with", async () => {
    const s = setup();
    expect(await publish(s.gh, s.rel, s.id)).toBe(7);
    expect(s.release()).toMatchObject({
      tag_name: "v0.4.0-pre.1",
      target_commitish: "c0ffee",
      draft: false,
      prerelease: true,
      make_latest: "false",
    });
    expect([...s.assets]).toEqual([
      ["release.json", 2],
      ["a+b.bin", 1000],
    ]);
    // Published last, and the list of releases is never asked: it lags (the first publish).
    expect(s.seen.map((l) => l.split(" ")[0])).toEqual(["POST", "POST", "POST", "PATCH"]);
    expect(await cleanUp(s.gh, "o/r", s.id)).toContain("left as it is");
    expect(s.release()).not.toBeNull();
  });

  test("a stable release is GitHub's latest", async () => {
    const s = setup({}, "latest");
    await publish(s.gh, s.rel, s.id);
    expect(s.release()).toMatchObject({
      draft: false,
      prerelease: false,
      make_latest: "true",
    });
  });

  test("a file that fails: not published, and the clean-up knows the draft", async () => {
    const s = setup({ failUpload: "a+b.bin" });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow(
      "a+b.bin was not uploaded: HTTP 502 no",
    );
    expect(s.release()).toMatchObject({ draft: true });
    expect(readFileSync(s.id, "utf8")).toBe("7\n");
    expect(await cleanUp(s.gh, "o/r", s.id)).toBe("deleted the draft 7");
    expect(s.release()).toBeNull();
  });

  test("published but the answer lost: read again, and it counts as published", async () => {
    const s = setup({ patch: ["lost"] });
    expect(await publish(s.gh, s.rel, s.id)).toBe(7);
    expect(s.seen.slice(-2).map((l) => l.split(" ")[0])).toEqual(["PATCH", "GET"]);
    expect(s.release()).toMatchObject({ draft: false });
  });

  test("GitHub down for a moment: asked to publish again", async () => {
    const s = setup({ patch: ["down", "down"] });
    expect(await publish(s.gh, s.rel, s.id)).toBe(7);
    expect(s.release()).toMatchObject({ draft: false });
  });

  test("never an answer: the clean-up deletes nothing, as it may be going public", async () => {
    const s = setup({ patch: Array<Patch>(6).fill("down") });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow("look at release 7");
    await expect(cleanUp(s.gh, "o/r", s.id)).rejects.toThrow("only if it is a draft");
    expect(s.release()).not.toBeNull();
    expect(s.seen.some((l) => l.startsWith("DELETE"))).toBe(false);
  });

  test("refused: said at once, and the clean-up deletes the draft", async () => {
    const s = setup({ patch: ["refused"] });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow(
      "was not published (the last answer: HTTP 422 no)",
    );
    expect(s.seen.filter((l) => l.startsWith("PATCH"))).toHaveLength(1);
    expect(await cleanUp(s.gh, "o/r", s.id)).toBe("deleted the draft 7");
  });

  test("held back by a rate limit: asked again, and deletable while only refused", async () => {
    const s = setup({ patch: ["limited", "limited"] });
    expect(await publish(s.gh, s.rel, s.id)).toBe(7);
    const t = setup({ patch: Array<Patch>(6).fill("limited") });
    await expect(publish(t.gh, t.rel, t.id)).rejects.toThrow("was not published");
    expect(await cleanUp(t.gh, "o/r", t.id)).toBe("deleted the draft 7");
  });

  test("refused after an unknown answer: still nothing is deleted", async () => {
    const s = setup({ patch: ["down", ...Array<Patch>(5).fill("refused")] });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow("look at release 7");
    await expect(cleanUp(s.gh, "o/r", s.id)).rejects.toThrow("only if it is a draft");
    expect(s.release()).not.toBeNull();
  });

  test("published, then an old read says draft: the clean-up deletes nothing", async () => {
    const s = setup();
    await publish(s.gh, s.rel, s.id);
    s.release()!.draft = true;
    await expect(cleanUp(s.gh, "o/r", s.id)).rejects.toThrow("only if it is a draft");
    expect(s.release()).not.toBeNull();
  });

  test("the files go to GitHub's upload address only", async () => {
    const s = setup({ wrongUploads: true });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow("an unknown address");
    expect(s.seen).toHaveLength(1);
  });

  test("no files: nothing is made", async () => {
    const s = setup();
    await expect(publish(s.gh, { ...s.rel, files: [] }, s.id)).rejects.toThrow("no files");
    expect(s.seen).toEqual([]);
  });
});

describe("the clean-up", () => {
  test("no draft was made: nothing is asked", async () => {
    const s = setup();
    expect(await cleanUp(s.gh, "o/r", s.id)).toBe("no draft was made");
    expect(s.seen).toEqual([]);
  });

  test("a draft GitHub does not show yet is tried again", async () => {
    const s = setup({ failUpload: "release.json", hiddenReads: 2 });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow();
    expect(await cleanUp(s.gh, "o/r", s.id)).toBe("deleted the draft 7");
  });

  test("one it never finds is said, not passed over", async () => {
    const s = setup({ failUpload: "release.json", hiddenReads: 99 });
    await expect(publish(s.gh, s.rel, s.id)).rejects.toThrow();
    await expect(cleanUp(s.gh, "o/r", s.id)).rejects.toThrow("the draft 7 may be left behind");
  });
});

describe("the command", () => {
  const run = async (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "publish-cli-"));
    open.push(() => rmSync(dir, { recursive: true, force: true }));
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "publish.ts"), ...args], {
      env: {
        TAG: "v0",
        GITHUB_REPOSITORY: "o/r",
        GH_TOKEN: "t",
        RUNNER_TEMP: dir,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    return { code: await p.exited, out, err };
  };
  const named = ["publish", "--title", "T", "--notes", "N", "--target", "c0ffee"];

  // None of these reaches the network: they end before the first call.
  test("exactly one of --prerelease and --latest", async () => {
    for (const kind of [[], ["--prerelease", "--latest"]]) {
      const r = await run([...named, ...kind, "x"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("::error::usage:");
    }
  });

  test("no files is an error, and a clean-up without a draft is not", async () => {
    expect((await run([...named, "--prerelease"])).err).toContain("no files to publish");
    expect(await run(["clean-up"])).toMatchObject({
      code: 0,
      out: "no draft was made\n",
    });
  });
});
