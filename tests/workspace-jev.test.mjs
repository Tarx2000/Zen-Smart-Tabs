import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkspaceJevPayload,
  classifyWorkspaceUnitsWithJev,
  evaluateWorkspaceAnswer,
  isCatchAllWorkspaceName,
  isGenericWorkspaceName,
  isPlaceholderWorkspaceName,
} from "../modules/workspace-jev.mjs";
import { estimateJevTokens, JEV_SAFE_MAX_TOKENS_PER_REQUEST } from "../modules/jev.mjs";

const spaces = [{ id: "a", name: "SocialMedia" }, { id: "b", name: "Development" }];
const unit = (name = "Flutter packages") => ({ id: name, name, kind: "group", workspaceId: "a", tabs: [] });
const settings = { model: "jev-test", apiKey: "test-token", jevProvider: "typesafe", consentToSendData: true };
const answer = (a = 0.2, b = 0.8) => ({ choice: "a", probabilities: { a, b } });
const response = (answers) => new Response(JSON.stringify({ answers }));

test("Workspace names own their meaning; misplaced contents cannot redefine named Spaces", () => {
  const payload = buildWorkspaceJevPayload({ model: "jev-test", workspaces: spaces.map((space) => ({ ...space, examples: [{ title: "MISFILED-FLUTTER", hostname: "pub.dev" }] })), units: [unit()] });
  assert.deepEqual(Object.keys(payload), ["model", "state", "questions"]);
  assert.deepEqual(Object.keys(payload.questions.unit_0.criteria), ["a", "b"]);
  assert.match(payload.questions.unit_0.criteria.a, /NAME is the highest authority/);
  assert.doesNotMatch(JSON.stringify(payload), /MISFILED-FLUTTER|__none__/);
});

test("Generic Space names get weak examples, excluding the unit being judged", () => {
  const ownTab = {};
  const input = { ...unit(), _tabs: [ownTab], tabs: [{ title: "Own tab", _tab: ownTab }] };
  const payload = buildWorkspaceJevPayload({ model: "jev-test", units: [input], workspaces: [{ id: "a", name: "Space2", examples: [{ title: "SELF-EVIDENCE", _tab: ownTab }, { title: "Other example" }] }, spaces[1]] });
  assert.match(payload.questions.unit_0.criteria.a, /weak contextual clues.*Other example/);
  assert.doesNotMatch(payload.questions.unit_0.criteria.a, /SELF-EVIDENCE/);
  assert.equal(isGenericWorkspaceName("Workspace 3"), true);
  assert.equal(isGenericWorkspaceName("💻"), true);
  assert.equal(isGenericWorkspaceName("SocialMedia"), false);
});

test("A complete folder tree is one question; duplicate Space names retain separate IDs", () => {
  const input = { ...unit(), kind: "folder", tabs: [{ title: "Flutter", hostname: "pub.dev" }, { title: "Dart", hostname: "dart.dev" }], groupNames: ["Subfolder"] };
  const payload = buildWorkspaceJevPayload({ model: "jev-test", units: [input], workspaces: spaces.map((space) => ({ ...space, name: "Same" })) });
  assert.equal(Object.keys(payload.questions).length, 1);
  assert.deepEqual(Object.keys(payload.questions.unit_0.criteria), ["a", "b"]);
  assert.equal(payload.state.units[0].tabs.length, 2);
  assert.deepEqual(payload.state.units[0].subgroups, ["Subfolder"]);
  assert.doesNotMatch(JSON.stringify(payload), /_tab/);
});

test("Argmax applies balanced ping-pong protection by default and legacy >0.10 margin in aggressive mode", () => {
  // Balanced (default): requires score >= max(0.30, 1.5/N), runnerUp margin >= 0.05, improvement > 0.10.
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.40, 0.49)).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.40, 0.50)).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.60, 0.70)).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.40, 0.51)).shouldMove, false);
  const balancedMove = evaluateWorkspaceAnswer(unit(), spaces, answer(0.20, 0.80));
  assert.equal(balancedMove.toWorkspaceId, "b");
  assert.equal(balancedMove.shouldMove, true);

  const three = [...spaces, { id: "c", name: "Other" }];
  // Balanced blocks close runner-up ambiguity (0.51 vs 0.48) and sub-floor scores (0.46 < 0.50).
  assert.equal(evaluateWorkspaceAnswer(unit(), three, { probabilities: { a: 0.1, b: 0.46, c: 0.44 } }).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), three, { probabilities: { a: 0.01, b: 0.51, c: 0.48 } }).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), three, { probabilities: { a: 0.10, b: 0.55, c: 0.35 } }).toWorkspaceId, "b");

  // Conservative requires stricter floor (max(0.45, 1.8/N)), >= 0.10 runner-up margin, > 0.15 improvement.
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.20, 0.80), { strictness: "conservative" }).shouldMove, false);
  assert.equal(evaluateWorkspaceAnswer(unit(), spaces, answer(0.08, 0.92), { strictness: "conservative" }).shouldMove, true);

  // Aggressive preserves legacy origin-only > 0.10 behavior.
  const aggressiveMove = evaluateWorkspaceAnswer(unit(), spaces, answer(0.40, 0.51), { strictness: "aggressive" });
  assert.equal(aggressiveMove.toWorkspaceId, "b");
  assert.equal(aggressiveMove.shouldMove, true);
  assert.equal(evaluateWorkspaceAnswer(unit(), three, { probabilities: { a: 0.1, b: 0.46, c: 0.44 } }, { strictness: "aggressive" }).toWorkspaceId, "b");
});

test("Exact ties keep the origin or otherwise use the existing Space order", () => {
  assert.equal(evaluateWorkspaceAnswer(unit(), [...spaces].reverse(), answer(0.5, 0.5)).toWorkspaceId, "a");
  const three = [...spaces, { id: "c", name: "Other" }];
  assert.equal(evaluateWorkspaceAnswer(unit(), three, { probabilities: { a: 0.1, b: 0.45, c: 0.45 } }, { strictness: "aggressive" }).toWorkspaceId, "b");
});

test("Container-bound Spaces restrict cross-space candidates to matching or unpinned Spaces when enabled", () => {
  const containerSpaces = [
    { id: "work", name: "Work", containerTabId: 2 },
    { id: "personal", name: "Personal", containerTabId: 3 },
    { id: "general", name: "General", containerTabId: 0 },
  ];
  const workUnit = {
    id: "u_work",
    name: "Work tab",
    kind: "tab",
    workspaceId: "work",
    originContainerTabId: 2,
    userContextIds: [2],
    tabs: [{ title: "Jira", hostname: "jira.test", userContextId: 2 }],
  };
  const payload = buildWorkspaceJevPayload({ model: "jev-test", workspaces: containerSpaces, units: [workUnit] });
  assert.deepEqual(Object.keys(payload.questions.unit_0.criteria), ["work", "general"]);

  const unrestricted = buildWorkspaceJevPayload({
    model: "jev-test",
    workspaces: containerSpaces,
    units: [workUnit],
    respectContainers: false,
  });
  assert.deepEqual(Object.keys(unrestricted.questions.unit_0.criteria), ["work", "personal", "general"]);
});

test("Missing, invalid and out-of-range scores never guess a target", () => {
  for (const probabilities of [{ b: 0.9 }, { a: null, b: 0.9 }, { a: "0.1", b: 0.9 }, { a: -1, b: 0.9 }, { a: 0.1, b: Infinity }, { a: 0.1, b: 90 }]) {
    assert.throws(() => evaluateWorkspaceAnswer(unit(), spaces, { probabilities }), /Space-Scores/);
  }
});

test("Only invalid answers retry once; successful answers and all following units survive", async () => {
  const inputs = [unit("first"), unit("broken"), unit("third")];
  const batches = [];
  const result = await classifyWorkspaceUnitsWithJev({
    units: inputs, workspaces: spaces, settings, wait: async () => {},
    fetchImpl: async (url, request) => {
      assert.equal(url, "https://api.typesafe.ai/v1/systemone");
      const payload = JSON.parse(request.body);
      batches.push(payload.state.units.map((item) => item.name));
      return batches.length === 1 ? response({ unit_0: answer(), unit_2: answer() }) : response({ unit_0: answer() });
    },
  });
  assert.deepEqual(batches, [["first", "broken", "third"], ["broken"]]);
  assert.deepEqual(result.decisions.map((decision) => decision.unit.name), ["first", "broken", "third"]);
  assert.deepEqual(result.errors, []);
});

test("A permanently broken element is attempted exactly twice and then reported", async () => {
  let calls = 0;
  const result = await classifyWorkspaceUnitsWithJev({
    units: [unit("broken"), unit("valid")], workspaces: spaces, settings, wait: async () => {},
    fetchImpl: async () => { calls++; return response(calls === 1 ? { unit_1: answer() } : {}); },
  });
  assert.equal(calls, 2);
  assert.equal(result.decisions.length, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].unit.name, "broken");
});

test("Failed requests retry once and later 25-question batches continue without fallback", async () => {
  let calls = 0;
  const inputs = Array.from({ length: 26 }, (_, i) => unit(String(i)));
  const result = await classifyWorkspaceUnitsWithJev({
    units: inputs, workspaces: spaces, settings, wait: async () => {},
    fetchImpl: async (url) => {
      calls++;
      assert.match(url, /typesafe/);
      if (calls < 3) return new Response("unavailable", { status: 503 });
      return response({ unit_0: answer() });
    },
  });
  assert.equal(calls, 3);
  assert.equal(result.errors.length, 25);
  assert.equal(result.decisions[0].unit.name, "25");
});

test("A transient connection failure recovers with one retry", async () => {
  let calls = 0;
  const result = await classifyWorkspaceUnitsWithJev({
    units: [unit()], workspaces: spaces, settings, wait: async () => {},
    fetchImpl: async () => { if (++calls === 1) throw new Error("offline"); return response({ unit_0: answer() }); },
  });
  assert.equal(calls, 2);
  assert.equal(result.decisions.length, 1);
});

test("Consent and configured Jev credentials are required, even with another engine selected", async () => {
  let calls = 0;
  const options = { units: [unit()], workspaces: spaces, fetchImpl: async () => { calls++; } };
  await assert.rejects(classifyWorkspaceUnitsWithJev({ ...options, settings: { ...settings, consentToSendData: false } }), /Datenfreigabe/);
  await assert.rejects(classifyWorkspaceUnitsWithJev({ ...options, settings: { ...settings, apiKey: "" } }), /Zugangsschlüssel/);
  assert.equal(calls, 0);
});

test("Zero or one Space and empty input make no network request", async () => {
  const fetchImpl = async () => { throw new Error("No network expected"); };
  for (const workspaces of [[], spaces.slice(0, 1)]) {
    assert.deepEqual(await classifyWorkspaceUnitsWithJev({ units: [unit()], workspaces, fetchImpl }), { decisions: [], errors: [] });
  }
  assert.deepEqual(await classifyWorkspaceUnitsWithJev({ units: [], workspaces: spaces, fetchImpl }), { decisions: [], errors: [] });
});

test("German and English catch-all Space names are recognized without false positives on topic Spaces", () => {
  const catchAllNames = [
    "Allgemein",
    "allgemein",
    "Allgemeines",
    "🏠 Allgemein",
    "1. Allgemein",
    "Sonstiges",
    "Standard",
    "Start",
    "Startseite",
    "Haupt",
    "Hauptbereich",
    "Unsortiert",
    "Posteingang",
    "General",
    "Default",
    "Default Space",
    "Main",
    "Misc",
    "Misc.",
    "Inbox",
    "📥 Inbox",
    "Home",
    "Unsorted",
  ];
  for (const name of catchAllNames) {
    assert.equal(isCatchAllWorkspaceName(name), true, `Expected catch-all: ${name}`);
    assert.equal(isGenericWorkspaceName(name), true, `Expected generic: ${name}`);
    assert.equal(isPlaceholderWorkspaceName(name), false, `Catch-all should not be placeholder: ${name}`);
  }

  const placeholders = ["", "   ", "💻", "Space2", "Workspace 3", "Arbeitsbereich 1", "Bereich 2", "Raum 1"];
  for (const name of placeholders) {
    assert.equal(isPlaceholderWorkspaceName(name), true, `Expected placeholder: ${name}`);
    assert.equal(isGenericWorkspaceName(name), true, `Expected generic: ${name}`);
    assert.equal(isCatchAllWorkspaceName(name), false, `Placeholder should not be catch-all: ${name}`);
  }

  const topicSpaces = [
    "Code",
    "Social Media",
    "SocialMedia",
    "Shopping",
    "Design",
    "Arbeit",
    "Work",
    "Personal",
    "Privat",
    "Finanzen",
    "Home Office",
    "Allgemeinmedizin",
    "Startups",
    "Restaurants",
    "Maintenance",
    "Code Space",
  ];
  for (const name of topicSpaces) {
    assert.equal(isGenericWorkspaceName(name), false, `Topic Space must NOT be generic: ${name}`);
    assert.equal(isCatchAllWorkspaceName(name), false, `Topic Space must NOT be catch-all: ${name}`);
  }
});

test("Catch-all Spaces like Allgemein describe fallback-only role and never leak misplaced tabs into criteria", () => {
  const userSpaces = [
    {
      id: "allg",
      name: "Allgemein",
      examples: [
        { title: "MISPLACED-GITHUB-PR", hostname: "github.com" },
        { title: "MISPLACED-AMAZON-CART", hostname: "amazon.de" },
      ],
    },
    { id: "code", name: "Code", examples: [] },
    { id: "social", name: "Social Media", examples: [] },
    { id: "shop", name: "Shopping", examples: [] },
  ];
  const folderUnit = {
    id: "folder_1",
    name: "Antigravity Plugins",
    kind: "folder",
    workspaceId: "allg",
    tabs: [
      { title: "Plugin SDK Docs", hostname: "docs.antigravity.dev", url: "https://docs.antigravity.dev/plugins/sdk?token=secret" },
      { title: "MCP Servers Repo", hostname: "github.com", url: "https://github.com/modelcontextprotocol/servers" },
      { title: "@modelcontextprotocol/sdk", hostname: "npmjs.com", url: "https://www.npmjs.com/package/@modelcontextprotocol/sdk" },
    ],
    groupNames: ["Templates"],
  };

  const payload = buildWorkspaceJevPayload({
    model: "jev-1.13.0",
    workspaces: userSpaces,
    units: [folderUnit],
  });

  // Catch-all Space metadata & fallback criterion without leaked misplaced tabs
  assert.equal(payload.state.spaces[0].generic, true);
  assert.equal(payload.state.spaces[0].catchAll, true);
  assert.equal(payload.state.spaces[1].generic, false);
  assert.equal(payload.state.spaces[1].catchAll, false);
  assert.match(payload.questions.unit_0.criteria.allg, /catch-all\/fallback/i);
  assert.doesNotMatch(payload.questions.unit_0.criteria.allg, /MISPLACED-GITHUB-PR|MISPLACED-AMAZON-CART/);
  assert.match(payload.questions.unit_0.criteria.code, /NAME is the highest authority/);

  // Folder unit is ONE indivisible question with concise summary, domains, and sanitized URL paths (no query secrets!)
  assert.equal(Object.keys(payload.questions).length, 1);
  const stateUnit = payload.state.units[0];
  assert.equal(stateUnit.kind, "folder");
  assert.equal(stateUnit.name, "Antigravity Plugins");
  assert.match(stateUnit.summary, /Antigravity Plugins/);
  assert.match(stateUnit.summary, /github\.com/);
  assert.deepEqual(stateUnit.domains, ["docs.antigravity.dev", "github.com", "npmjs.com"]);
  assert.equal(stateUnit.tabs[0].path, "/plugins/sdk");
  assert.doesNotMatch(JSON.stringify(payload), /token=secret/);
  assert.ok(estimateJevTokens(payload) < JEV_SAFE_MAX_TOKENS_PER_REQUEST);
});

test("Catch-all Allgemein routes strong topic fits into Code/Social Media/Shopping without trapping them, while blocking noise and keeping topic ping-pong protection", () => {
  const fourSpaces = [
    { id: "allg", name: "Allgemein" },
    { id: "code", name: "Code" },
    { id: "social", name: "Social Media" },
    { id: "shop", name: "Shopping" },
  ];
  const twoSpaces = [
    { id: "allg", name: "Allgemein" },
    { id: "code", name: "Code" },
  ];
  const fromAllgemein = { id: "u1", name: "Antigravity Plugins", kind: "folder", workspaceId: "allg", tabs: [] };
  const fromCode = { id: "u2", name: "Self-Hosted Media", kind: "folder", workspaceId: "code", tabs: [] };

  // 2 Spaces (Allgemein + Code): 0.70 vs 0.30 MUST escape Allgemein (previously blocked by 1.5/2 = 0.75!)
  const twoSpaceEscape = evaluateWorkspaceAnswer(fromAllgemein, twoSpaces, {
    probabilities: { allg: 0.30, code: 0.70 },
  });
  assert.equal(twoSpaceEscape.shouldMove, true);
  assert.equal(twoSpaceEscape.toWorkspaceId, "code");

  // 2 Spaces coin flip (0.48 vs 0.52) stays in Allgemein
  assert.equal(
    evaluateWorkspaceAnswer(fromAllgemein, twoSpaces, { probabilities: { allg: 0.48, code: 0.52 } }).shouldMove,
    false,
  );

  // 4 Spaces: Code wins cleanly over Allgemein and all rival topics -> escapes Allgemein
  const fourSpaceEscape = evaluateWorkspaceAnswer(fromAllgemein, fourSpaces, {
    probabilities: { allg: 0.39, code: 0.45, social: 0.10, shop: 0.06 },
  });
  assert.equal(fourSpaceEscape.shouldMove, true);
  assert.equal(fourSpaceEscape.toWorkspaceId, "code");

  // 4 Spaces: Shopping loose tab escapes Allgemein -> Shopping
  const shopEscape = evaluateWorkspaceAnswer(
    { id: "u_shop", name: "Amazon Headphones", kind: "tab", workspaceId: "allg", tabs: [] },
    fourSpaces,
    { probabilities: { allg: 0.20, code: 0.05, social: 0.05, shop: 0.70 } },
  );
  assert.equal(shopEscape.shouldMove, true);
  assert.equal(shopEscape.toWorkspaceId, "shop");

  // 4 Spaces: flat noise across all Spaces stays in Allgemein
  assert.equal(
    evaluateWorkspaceAnswer(fromAllgemein, fourSpaces, {
      probabilities: { allg: 0.25, code: 0.27, social: 0.24, shop: 0.24 },
    }).shouldMove,
    false,
  );

  // 4 Spaces: ambiguous tie between two rival topic Spaces (Code 0.35 vs Social 0.31) stays in Allgemein
  assert.equal(
    evaluateWorkspaceAnswer(fromAllgemein, fourSpaces, {
      probabilities: { allg: 0.34, code: 0.35, social: 0.31, shop: 0.00 },
    }).shouldMove,
    false,
  );

  // Ping-pong protection: item already in topic Space `Code` does NOT bounce to `Allgemein` or `Social Media` on weak margin
  assert.equal(
    evaluateWorkspaceAnswer(fromCode, fourSpaces, {
      probabilities: { allg: 0.48, code: 0.40, social: 0.06, shop: 0.06 },
    }).shouldMove,
    false,
  );
  assert.equal(
    evaluateWorkspaceAnswer(fromCode, fourSpaces, {
      probabilities: { allg: 0.05, code: 0.42, social: 0.48, shop: 0.05 },
    }).shouldMove,
    false,
  );

  // Truly unrelated tab in `Code` DOES return cleanly to `Allgemein`
  const returnToCatchAll = evaluateWorkspaceAnswer(fromCode, fourSpaces, {
    probabilities: { allg: 0.78, code: 0.10, social: 0.06, shop: 0.06 },
  });
  assert.equal(returnToCatchAll.shouldMove, true);
  assert.equal(returnToCatchAll.toWorkspaceId, "allg");
});

test("Single-unit token limit error (HTTP 413 / max_tokens) retries in compactMode and succeeds", async () => {
  const userSpaces = [{ id: "allg", name: "Allgemein" }, { id: "code", name: "Code" }];
  const bigFolder = {
    id: "big_folder",
    name: "Self-Hosted Media",
    kind: "folder",
    workspaceId: "allg",
    tabs: Array.from({ length: 12 }, (_, i) => ({
      title: `Tab ${i} Self-Hosted Jellyfin Docker Compose Config`,
      hostname: `host-${i}.dev`,
      url: `https://host-${i}.dev/docs/setup/guide`,
    })),
  };

  const payloads = [];
  const result = await classifyWorkspaceUnitsWithJev({
    units: [bigFolder],
    workspaces: userSpaces,
    settings,
    wait: async () => {},
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body);
      payloads.push(parsed);
      if (payloads.length === 1) {
        return new Response("", { status: 413 });
      }
      return response({ unit_0: { choice: "code", probabilities: { allg: 0.12, code: 0.88 } } });
    },
  });

  assert.equal(payloads.length, 2);
  assert.ok(payloads[0].state.units[0].summary, "Initial request includes full folder summary");
  assert.equal(payloads[1].state.units[0].summary, undefined, "Compact retry strips summary");
  assert.equal(payloads[1].state.units[0].tabs.length, 3, "Compact retry trims sample tabs to 3");
  assert.equal(result.errors.length, 0);
  assert.equal(result.decisions[0].toWorkspaceId, "code");
  assert.equal(result.decisions[0].shouldMove, true);
});
