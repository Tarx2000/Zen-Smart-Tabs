# Zen Smart Tabs

**Smart, rule-first & AI-powered tab organization with native-feel animated folders for [Zen Browser](https://zen-browser.app)** — distributed as a standalone mod for the [Sine](https://github.com/CosmoCreeper/Sine) mod loader.

Click the wand button in your Zen workspace separator (or trigger the command from any Space) to instantly sort messy tabs into clean, color-coordinated folders — powered by deterministic domain rules first, plus optional two-stage AI grouping via **Jev** and your favorite local or cloud LLM.

![Zen Smart Tabs sorting tabs into groups in the Zen sidebar](assets/in-action.gif)

---

## Key Features

- **Rule-First + Two-Stage AI Sorting**
  1. **Domain & URL Rules** run locally with zero latency: map domains or path patterns (like `github.com/*`) into permanent colored groups.
  2. **Skip Domains** automatically exclude sensitive or temporary domains and keep them loose at the top of the workspace.
  3. **Stage 1 (Jev)** classifies remaining tabs into your existing folders, respecting dynamic token/batch limits and auto-splitting oversized batches cleanly.
  4. **Stage 2 (Multi-Provider LLM)** creates fresh groups for leftover ungrouped tabs — apply right away or **preview the plan** before touching a single tab.
- **Workspace / Space Auto-Routing**
  Right-click any Zen Space and choose **Alle Spaces automatisch sortieren** to route tabs and intact folders across your existing Spaces based on Space topics (see [Workspace sorting](docs/workspace-sorting.md)).
- **Native-Feel Animated Folders (Built In)**
  - **Smooth Open & Close Animations:** Interruptible GPU-composited open/close height & reverse-stagger slide animations (`prefers-reduced-motion` aware).
  - **Tab-Like Drag Reordering:** Dragging a folder hides its origin slot cleanly, shifts surrounding tabs and folders smoothly with Zen's native `--tab-dragover-transition`, auto-scrolls at top/bottom strip edges, and never accidentally nests folders inside other folders.
  - **Auto-Expand on Tab Hover:** Drag a normal tab over a collapsed folder's center for 650 ms to pop it open smoothly on hover.
  - **Tab-Count Pills & Context-Menu Rename:** Subtle cross-fading tab-count badge when collapsed; rename folders cleanly via Right-Click → **Rename** (rapid clicking toggles open/close without hijacking you into inline edit).
  - **Session Persistence:** Groups stay **collapsed across restarts**, working around Zen's session-store reset.
- **Privacy & Explicit Consent Gate**
  AI sorting stays disabled until you opt in and grant explicit data-sending consent. API keys are masked in settings and excluded from rule exports.

---

## Installing in Zen Browser (Sine)

1. Open Zen Settings → **Sine** and enable **"Enable installing JS from unofficial sources"**, then restart Zen.
2. In Sine's repository installer, add:

```text
Tarx2000/Zen-Smart-Tabs
```

3. Restart Zen once after installation.

> **Upgrading from an older fork?**
> Uninstall `zen-tab-sorting` (`LoopRook/Zen-Tab-Sorting`), `Zen Tab Wand`, or `OpenTabSort Zen` first so only **Zen Smart Tabs** manages the wand button and sidebar DOM. Your existing rules, Skip Domains, custom providers, and settings under `extensions.zen-auto-organize.*` carry over automatically.

After installing, a **wand button** appears in your workspace separator:
- **Left-click** sorts the active workspace.
- **Right-click any tab** to add its hostname/pattern to a rule or the skip list, or move tabs quickly with the searchable **Move to Folder…** popover.
- **Right-click any Space** to auto-route tabs and folders across Spaces.

---

## AI Providers & Configuration

Configure **Stage 1 (Jev)** via TypeSafe or OpenRouter, and choose any **Stage 2 LLM** for new group creation:

| Provider | Connection settings |
| --- | --- |
| **ChatGPT** | Sign in with ChatGPT (OAuth + auto token refresh); load or enter a model |
| **PrimaLabs** | API key, endpoint and model |
| **OpenAI-compatible** | API key, base URL and model |
| **Gemini** | API key and model |
| **Ollama** | Local host and model; optional preloading & loopback convenience |
| **Custom** | OpenAI or Ollama request format, custom endpoint, key and model |

Every stage provides its own connection test button inside Sine's mod preferences, and credentials are preserved independently when switching providers.

---

## Visual Customization & Settings

Zen Smart Tabs organizes preferences cleanly into **1. Existing groups — Jev**, **2. New groups — LLM**, and **3. Sorting behavior**, alongside collapsible panels for **Domain Rules**, **Skip Domains**, **Backup and Restore**, and **Appearance**:

![An expanded group showing its accent bar above a collapsed group showing its marker](assets/Overview.png)

Customize group accent bars, folder icons, collapsed group markers (`Circle` / `Rounded square` / off), tab-count badges, and Zia-compatible sidebar styling without fighting Zen's native themes:

| Circle | Rounded square |
| --- | --- |
| ![Groups marked with circles](assets/Circle.png) | ![The same groups marked with rounded squares](assets/Square.png) |

Right-clicking any group header also provides **Rename** and **Dissolve group** (ungroups tabs back to the top of the workspace).

---

## Development & Verification

```sh
npm install
npm run check
```

`npm run check` validates the Sine manifest, preferences schema, security/privacy checks (ensuring zero hardcoded secrets or unconsented network requests), parity checks, and the full `node --test` suite.

To launch an isolated end-to-end Zen test profile (requires a local Zen + Sine installation; never modifies your main profile):

```sh
npm run e2e:zen -- --tabs 300
```

---

## Credits & Inspirations

**Zen Smart Tabs** is built as an independent standalone project inspired by and building upon the shoulders of amazing open-source Zen mods (all MIT licensed):

- **[Zen Tab Sorting](https://github.com/LoopRook/Zen-Tab-Sorting)** by **LoopRook** — Jev two-stage routing, Workspace/Space sorting, and provider architecture
- **[OpenTabSort Zen](https://github.com/nggurbanov/OpenTabSort-Zen)** by **nggurbanov** — remote multi-provider support and test harness
- **[Zen Tab Wand](https://github.com/flantig/Zen-Tab-Wand)** by **flantig** — original wand sorting concept, domain rules, and collapsed-state persistence (mod based on OpenTabSort Zen / Zen Tab Wand foundations)
- **[Advanced Tab Groups](https://github.com/Vertex-Mods/Advanced-Tab-Groups)** (`12th-devs` / `imthi`) — folder-look aesthetics and header drag edge targeting (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md))

---

## License

MIT License — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
