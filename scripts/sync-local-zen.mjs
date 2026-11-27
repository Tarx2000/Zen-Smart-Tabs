#!/usr/bin/env node
// Sync the local Zen Smart Tabs working tree straight into your active Zen Browser
// Sine profile and purge Zen's startupCache so updates take effect immediately on
// the very next browser restart (no GitHub CDN / Sine cache wait).
//
// Usage:
//   npm run sync:zen
//   npm run sync:zen -- --dry-run
//   npm run sync:zen -- --profile "/path/to/zen/profile"

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, platform } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MOD_ID = "zen-smart-tabs";
const SYNC_FILES = [
  "auto-organize.uc.mjs",
  "userChrome.css",
  "theme.json",
  "preferences.json",
  "README.md",
  "LICENSE",
];
const SYNC_DIRS = ["modules", "styles", "assets"];

export const getZenAppDataRoot = (osPlatform = platform(), home = homedir()) => {
  if (osPlatform === "darwin") {
    return join(home, "Library", "Application Support", "zen");
  }
  if (osPlatform === "win32") {
    return join(process.env.APPDATA || join(home, "AppData", "Roaming"), "zen");
  }
  return join(home, ".zen");
};

export const getZenCacheRoot = (osPlatform = platform(), home = homedir()) => {
  if (osPlatform === "darwin") {
    return join(home, "Library", "Caches", "Zen");
  }
  if (osPlatform === "win32") {
    return join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "Zen");
  }
  return join(home, ".cache", "zen");
};

export const parseDefaultProfileFromIni = (iniText, zenRoot) => {
  const sections = [];
  let current = null;
  for (const rawLine of String(iniText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      current = { name: header[1], props: {} };
      sections.push(current);
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf("=");
    if (eq > 0) {
      current.props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }

  // Prefer [Install*] Default=..., then [Profile*] with Default=1, then first [Profile*].
  const install = sections.find((s) => s.name.startsWith("Install") && s.props.Default);
  if (install?.props.Default) {
    return isAbsolute(install.props.Default)
      ? install.props.Default
      : resolve(zenRoot, install.props.Default);
  }
  const profiles = sections.filter((s) => s.name.startsWith("Profile") && s.props.Path);
  const picked = profiles.find((s) => s.props.Default === "1") || profiles[0];
  if (!picked) return null;
  const rel = picked.props.IsRelative !== "0";
  return rel ? resolve(zenRoot, picked.props.Path) : picked.props.Path;
};

export const resolveZenProfileDir = (explicitProfile = null) => {
  if (explicitProfile) return resolve(explicitProfile);
  if (process.env.ZEN_PROFILE_DIR) return resolve(process.env.ZEN_PROFILE_DIR);
  const zenRoot = getZenAppDataRoot();
  const iniPath = join(zenRoot, "profiles.ini");
  if (!existsSync(iniPath)) return null;
  return parseDefaultProfileFromIni(readFileSync(iniPath, "utf8"), zenRoot);
};

export const syncLocalZen = ({
  repoRoot = REPO_ROOT,
  profileDir = null,
  dryRun = false,
} = {}) => {
  const targetProfile = resolveZenProfileDir(profileDir);
  if (!targetProfile || !existsSync(targetProfile)) {
    throw new Error(
      `Zen profile not found (${targetProfile || "profiles.ini missing"}). Pass --profile "<path>".`,
    );
  }

  const sineModsDir = join(targetProfile, "chrome", "sine-mods");
  const modDir = join(sineModsDir, MOD_ID);
  const theme = JSON.parse(readFileSync(join(repoRoot, "theme.json"), "utf8"));
  const copied = [];

  if (!dryRun) {
    mkdirSync(modDir, { recursive: true });
  }

  for (const file of SYNC_FILES) {
    const src = join(repoRoot, file);
    if (!existsSync(src)) continue;
    const dst = join(modDir, file);
    if (!dryRun) cpSync(src, dst, { force: true });
    copied.push(file);
  }

  for (const dir of SYNC_DIRS) {
    const src = join(repoRoot, dir);
    if (!existsSync(src)) continue;
    const dst = join(modDir, dir);
    if (!dryRun) {
      rmSync(dst, { recursive: true, force: true });
      cpSync(src, dst, { recursive: true, force: true });
    }
    copied.push(`${dir}/`);
  }

  const modsJsonPath = join(sineModsDir, "mods.json");
  let updatedModsJson = false;
  if (existsSync(modsJsonPath)) {
    const mods = JSON.parse(readFileSync(modsJsonPath, "utf8"));
    if (mods && mods[MOD_ID]) {
      mods[MOD_ID].version = theme.version;
      mods[MOD_ID].updatedAt = theme.updatedAt;
      if (!dryRun) {
        writeFileSync(modsJsonPath, JSON.stringify(mods), "utf8");
      }
      updatedModsJson = true;
    }
  }

  const profileName = basename(targetProfile);
  const cacheCandidates = [
    join(getZenCacheRoot(), "Profiles", profileName, "startupCache"),
    join(targetProfile, "startupCache"),
  ];
  const clearedCaches = [];
  for (const cacheDir of cacheCandidates) {
    if (!existsSync(cacheDir)) continue;
    if (!dryRun) rmSync(cacheDir, { recursive: true, force: true });
    clearedCaches.push(cacheDir);
  }

  return {
    version: theme.version,
    profileDir: targetProfile,
    modDir,
    copied,
    updatedModsJson,
    clearedCaches,
    dryRun,
  };
};

const isCli = process.argv[1] === fileURLToPath(import.meta.url);
if (isCli) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const idx = args.indexOf("--profile");
  const profileDir = idx !== -1 ? args[idx + 1] : null;
  const result = syncLocalZen({ profileDir, dryRun });
  const prefix = dryRun ? "[dry-run] " : "";
  console.log(`${prefix}Synced Zen Smart Tabs v${result.version} -> ${result.modDir}`);
  console.log(`${prefix}Items: ${result.copied.join(", ")}`);
  if (result.updatedModsJson) {
    console.log(`${prefix}Updated mods.json version to ${result.version}`);
  }
  if (result.clearedCaches.length > 0) {
    console.log(`${prefix}Cleared startupCache: ${result.clearedCaches.join(", ")}`);
  }
  console.log("Restart Zen Browser (Cmd+Q -> reopen) to load immediately.");
}
