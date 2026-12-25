/* Checks that need no browser: every script parses, and the version pairs match. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");

/* ext: "cjs" for a plain browser script, "mjs" for a Cloudflare Worker (it uses export) */
function nodeCheck(code, ext) {
  const dir = mkdtempSync(join(tmpdir(), "hitbox-"));
  try {
    const file = join(dir, "script." + ext);
    writeFileSync(file, code);
    const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function find(path, re) {
  const m = read(path).match(re);
  assert.ok(m, `${path}: nothing matches ${re}`);
  return m[1];
}

const html = read("index.html");
const blocks = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];

test("index.html has its script blocks", () => {
  assert.ok(blocks.length >= 2, `found ${blocks.length}`);
});
blocks.forEach((m, i) => test(`index.html script block ${i + 1} parses`, () => {
  /* blank lines in front, so an error names the real line of index.html */
  const before = html.slice(0, m.index + m[0].indexOf(">") + 1).split("\n").length - 1;
  nodeCheck("\n".repeat(before) + m[1], "cjs");
}));
test("sw.js parses", () => nodeCheck(read("sw.js"), "cjs"));
for (const w of ["hitbox-art-worker.js", "hitbox-psn-worker.js"])
  test(`worker/${w} parses`, () => nodeCheck(read("worker/" + w), "mjs"));

test("poster service: WORKER_VERSION matches ART_WANT", () => {
  assert.equal(
    find("index.html", /\bART_WANT = "([\d.]+)"/),
    find("worker/hitbox-art-worker.js", /^const WORKER_VERSION = "([\d.]+)"/m));
});
test("PS5 and PC service: WORKER_VERSION matches PSN_WANT", () => {
  assert.equal(
    find("index.html", /\bPSN_WANT = "([\d.]+)"/),
    find("worker/hitbox-psn-worker.js", /^const WORKER_VERSION = "([\d.]+)"/m));
});
test("PC tracker: $TrackerVersion matches tracker/version.txt", () => {
  assert.equal(
    read("tracker/version.txt").trim(),
    find("tracker/hitbox-tracker.ps1", /^\$TrackerVersion = '([\d.]+)'/m));
});

test("the site is published only after the tests pass", () => {
  const jobs = read(".github/workflows/tests.yml").split(/^jobs:$/m)[1].split(/^ {2}(?=[\w-]+:$)/m);
  const job = name => {
    const j = jobs.find(x => x.startsWith(name + ":"));
    assert.ok(j, `tests.yml has no ${name} job`);
    return j;
  };
  assert.match(job("pages-source"), /^ {4}needs: tests$/m);
  assert.match(job("pages-source"), /^ {4}if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'$/m);
  assert.match(job("publish"), /^ {4}needs: \[tests, pages-source\]$/m);
  for (const j of jobs) {
    assert.doesNotMatch(j, /always\(\)|continue-on-error/);
    if (!j.startsWith("publish:")) assert.doesNotMatch(j, /deploy-pages/);
  }
});
