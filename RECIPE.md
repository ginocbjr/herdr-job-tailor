# Job Tailor

Job Tailor is a Herdr overlay dialog that lets you paste any job posting URL or description and launch a 3-stage resume and cover letter tailoring pipeline using whichever coding agent you already have installed. Point it once at three local inputs — your resume, your professional profile, and one or more files or folders describing your current job and work — and every run opens a new terminal tab that produces a job analysis, an evidence-backed fit assessment, an ATS-friendly tailored resume, and a concise cover letter in its own application folder.

![Job Tailor](preview.png)

## What you see

A centered 580×560 px dialog painted in `theme().popover` with 18 px padding and `theme().foreground` text:

- **Header row:** Left side shows the 15 px semibold title `Job Tailor` above an 11.5 px `dim` subtitle naming the active coding agent (`3-stage resume & cover letter pipeline via <Agent>`). Right side has three 26 px rounded pill tabs (`Tailor`, `Traces` with count when > 0, and `Setup`, the active one highlighted with `selected` fill and `accent` border/text), a 6 px status dot on `Setup` (`done` when all three required inputs are configured, `blocked` otherwise), and an 11 px `dim` `Esc` hint when opened as an overlay.
- **Setup view** (shown automatically until the three required inputs are set, or whenever `Setup` is clicked):
  - An 11.5 px `muted` intro line explaining that all files stay local and are read directly by the chosen coding agent.
  - A scrollable stack of six `background`-filled 8 px-rounded cards separated by 8 px gaps:
    1. **1 Resume (Required):** numbered badge (`selected`/`accent` once set, `raised`/`muted` when empty), `Pick File` / `Change` and `Clear` 24 px buttons, and the truncated `~/...` path or format hint.
    2. **2 Professional Profile (Required):** same layout for a career summary, bio, or positioning notes file.
    3. **3 Current Job & Work Context (Required):** `+ Files` and `+ Folder` buttons, plus a vertical list of selected paths in `raised` rows, each with an inline `×` remove control.
    4. **Output Folder:** shows the resolved applications directory (defaults to `<resume folder>/applications`, or `~/job-applications` before a resume is chosen) with `Change` and `Default` buttons.
    5. **Coding Agent:** a wrapping row of clickable chips for every installed agent returned by `knownAgents()`, each showing its 12 px program icon and name, with the active agent highlighted in `selected` fill and `accent` border/text.
    6. **Agentic Step Logging (JSONL):** toggle button (`Enabled` / `Disabled`, default `Enabled`) and the resolved trace log directory (`<outputDir>/logs/`).
  - **Footer row:** left status text (`All 3 required inputs configured` in `done`, or `Set all 3 required inputs to start` in `dim`), right `Done — Go to Tailor` / `Back to Tailor` 30 px button (`solid` fill when ready, `raised` otherwise).
- **Traces view:**
  - Header showing `Trace Logs (<outputDir>/logs)` and a `Refresh` button.
  - Scrollable list of up to 15 most recent `.jsonl` trace files sorted newest first. Each card shows the run title, step count badge, status badge (`all ok` in `done` or `N error(s)` in `blocked`), trace ID, participating agents, total duration, and UTC timestamp. Clicking a card opens a terminal tab running `python3 <mod>/view_trace.py <trace.jsonl> -v`.
- **Tailor view:**
  - **3-stage pipeline strip:** three `raised` chips joined by `→` arrows: `1 Job Reviewer → 2 Fit Reviewer → 3 Resume & Cover Letter`.
  - **Input summary or setup callout:** if setup is complete, a single `dim` line listing the resume filename, profile filename, and context item count; if incomplete, a `blocked`-bordered callout with an `Open Setup →` button.
  - **Job Posting URL or Description:** 36 px `Input` (`background` fill, `accent` border when focused, `input` border otherwise).
  - **Application Folder Slug (Optional):** 34 px `Input` for choosing `<outputDir>/<slug>/` (defaults to `<company>-<role>` derived by the agent).
  - **Action row:** right-aligned `Cancel` (`raised`) and `Run 3-Stage Pipeline` (`solid`) 30 px buttons.
  - **Recent Applications list:** scrollable list of up to 12 subdirectories found in the output folder, sorted alphabetically. Each row shows the folder slug on the left and four 10 px deliverable chips on the right (`Analysis`, `Fit`, `Resume`, `Cover Letter`), tinted `selected`/`accent` when the corresponding markdown file (`job-analysis.md`, `fit-assessment.md`, `resume.md`, `cover-letter.md`) exists and `raised`/`dim` when absent.

## How it behaves

- **Opening:** Opens from the Command Palette under the `Career` group as `Job Tailor — Resume & Cover Letter` (`mod.open` with `{ name: "job-tailor" }`), or via any custom keybinding pointing to `mod.open:job-tailor`.
- **First-run flow:** Opens directly to `Setup` if any of the three required inputs (resume, professional profile, work context) is missing; otherwise opens to `Tailor` and focuses the Job Posting input.
- **File & folder pickers:** Clicking `Pick File` / `Change` opens the OS single-file picker (`pickFiles`); `+ Files` opens a multi-file picker; `+ Folder` and output `Change` open the OS folder picker (`pickFolder`). Context paths are deduplicated and each can be removed individually with `×`.
- **Persistence:** All five settings (`resumePath`, `profilePath`, `contextPaths`, `outputDir`, `agentKey`) save immediately to Herdr's shared state (`job-tailor.config`) and persist across app restarts. Installed agents are cached in `job-tailor.agents` and refreshed on open via `knownAgents()`.
- **Running the pipeline:** Pressing Enter in either input or clicking `Run 3-Stage Pipeline` validates that setup is complete, a job posting was entered, and at least one installed coding agent is available. On success, it closes the overlay, launches a new terminal tab (`tab.new`) in the workspace folder with the selected agent's `argv` and the self-contained 3-stage prompt as `task`, and posts an `info` toast (`Job Tailor started`).
- **Agent status:** The mod itself does not render live agent status badges; once launched, the new tab is a standard Herdr agent tab whose `working`, `blocked`, `done`, and `idle` states appear in the user's existing sidebar and tab bar.
- **Recent applications:** Hovering a saved application row highlights it in `raised`; clicking it closes the overlay and opens a new terminal tab directly in that application's folder.
- **Keyboard:** `Escape` closes the overlay from either view. `Enter` in either text field submits the pipeline.

## Built from

- **Mod folder:** `mods/job-tailor/` containing `mod.json`, `main.js`, `agent_logger.py` (Python 3 stdlib-only JSONL step logger with `start`/`end`/`log` CLI), and `view_trace.py` (CLI tree viewer). No custom layout file, no extra assets, and no `keys.json` required.
- **`mod.json`:** `"place": "none"`, `"overlay": { "width": 580, "height": 560 }`, and one `palette` entry (`"group": "Career"`, `"command": "mod.open"`, `"args": { "name": "job-tailor" }`).
- **UI imports:** `View`, `div`, `svg`, `image` from `"gpui-kit"`; `v_flex`, `h_flex`, `InputState`, `Input` from `"gpui-base"`.
- **`herdr` functions used:** `run`, `props`, `closeOverlay`, `theme`, `spaces`, `notify`, `checking`, `home`, `appHome`, `shared`, `setShared`, `knownAgents`, `pickFiles`, `pickFolder`, `exec`, `readTextFile`.
- **Programs run:** `python3` (only when Agentic Step Logging is enabled, to invoke `agent_logger.py` on launch and `view_trace.py` when inspecting a trace).
- **Filesystem:** `fs.readdir` from `"fs/promises"` (read-only scan of the configured output folder to list recent applications and check for the 4 expected markdown files).
- **App commands called:** `tab.new` (with `{ name, folder, argv, task, space? }` to launch the pipeline, or `{ name, folder }` to open a saved application folder).
- **Shipped mods / icons used:** None directly; agent chips render each agent's own `icon` from `knownAgents()`.

## Watch out

- **Minimum user requirements:** Users do not need any specific vault or folder structure, but they must have three local inputs ready to pick: (1) a copy of their resume, (2) a professional profile or career summary file, and (3) at least one file or folder with details about their current job and work.
- **Installed coding agent required:** The mod relies on `knownAgents()` and requires at least one supported coding agent CLI (such as Claude Code, Codex, Gemini CLI, Cursor, Antigravity `agy`, etc.) installed on the local machine.
- **Antigravity (`agy`) prompt flag:** Antigravity CLI expects `-i <prompt>` in `argv` (`{ argv: [...agent.run, "-i", prompt] }`) rather than Herdr's generic `task` field; other agents use `{ argv: agent.run, task: prompt }`.
- **Shared state over `localStorage`:** Overlay `props()` include a dynamic overlay ID on every open, so configuration is stored in `shared("job-tailor.config")` rather than `localStorage` to guarantee persistence across opens and restarts.
- **Local machine only:** `pickFiles`, `pickFolder`, and `fs.readdir` operate on the local machine (`!s.machine`). Remote spaces are not targeted.
- **Recent list cap:** Only the first 12 non-hidden subdirectories in the output folder are displayed.
- **Input release on close:** Both `InputState` instances are released in `async close()` to avoid leaking GPUI text state.
- **Check-mode guard:** `init()` skips `knownAgents()`, `fs.readdir()`, and delayed focus timers when `checking()` is true so `herdr-app check` stays side-effect-free.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/job-tailor` exits `0` with `check passed`.
- Opening the Command Palette shows `Job Tailor — Resume & Cover Letter` under `Career` and opens the 580×560 overlay.
- On a fresh config, the dialog opens to `Setup` with a `blocked` dot on the `Setup` tab; picking a resume, a professional profile, and at least one context file or folder turns the dot `done` and persists across reopening the overlay and restarting Herdr.
- Installed coding agents appear as selectable chips in `Setup`, and switching agents updates the dialog subtitle and the launched `argv`.
- Submitting a job posting URL or pasted description in `Tailor` closes the overlay, posts the `Job Tailor started` toast, and opens a new terminal tab running the selected agent with the 3-stage prompt referencing the user's chosen files.
- Clicking a folder in `Recent Applications` closes the overlay and opens a new terminal tab in that application directory.
