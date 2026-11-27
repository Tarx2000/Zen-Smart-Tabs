import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDefaultProfileFromIni, syncLocalZen } from "../scripts/sync-local-zen.mjs";

test("parseDefaultProfileFromIni prefers [Install*] Default and falls back to [Profile*] Default=1", () => {
  const ini = [
    "[InstallABC]",
    "Default=Profiles/main.Default (release)",
    "Locked=1",
    "[Profile0]",
    "Name=Other",
    "IsRelative=1",
    "Path=Profiles/other",
    "Default=1",
  ].join("\n");
  assert.equal(
    parseDefaultProfileFromIni(ini, "/tmp/zen"),
    "/tmp/zen/Profiles/main.Default (release)",
  );

  const iniNoInstall = [
    "[Profile0]",
    "Name=Alpha",
    "IsRelative=1",
    "Path=Profiles/alpha",
    "[Profile1]",
    "Name=Beta",
    "IsRelative=1",
    "Path=Profiles/beta",
    "Default=1",
  ].join("\n");
  assert.equal(parseDefaultProfileFromIni(iniNoInstall, "/tmp/zen"), "/tmp/zen/Profiles/beta");
});

test("syncLocalZen copies mod files, updates mods.json version, and clears profile startupCache", () => {
  const base = mkdtempSync(join(tmpdir(), "zen-sync-test-"));
  try {
    const profileDir = join(base, "profile");
    const sineDir = join(profileDir, "chrome", "sine-mods");
    const startupCacheDir = join(profileDir, "startupCache");
    mkdirSync(sineDir, { recursive: true });
    mkdirSync(startupCacheDir, { recursive: true });
    writeFileSync(join(startupCacheDir, "scriptCache.bin"), "stale");
    writeFileSync(
      join(sineDir, "mods.json"),
      JSON.stringify({ "zen-smart-tabs": { id: "zen-smart-tabs", version: "1.0.0" } }),
    );

    const res = syncLocalZen({ profileDir, dryRun: false });
    assert.ok(res.copied.includes("auto-organize.uc.mjs"));
    assert.ok(res.copied.includes("modules/"));
    assert.ok(res.copied.includes("styles/"));
    assert.equal(res.updatedModsJson, true);
    assert.equal(existsSync(join(sineDir, "zen-smart-tabs", "modules", "group-drag.mjs")), true);
    assert.equal(existsSync(startupCacheDir), false, "Clears stale startupCache directory");

    const updatedMods = JSON.parse(readFileSync(join(sineDir, "mods.json"), "utf8"));
    assert.equal(updatedMods["zen-smart-tabs"].version, res.version);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
