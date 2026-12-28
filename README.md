# Job Tailor (Herdr Mod)

A [Herdr](https://herdr.dev) overlay mod that turns any job posting URL or description into a tailored resume and cover letter using a 3-stage pipeline powered by whichever coding agent you already have installed.

![Job Tailor](preview.png)

## Features

- **Bring your own files (no rigid folder structure):** Point Setup at any local files or folders for your career inputs. Everything stays on your machine.
- **Bring your own coding agent:** Automatically detects installed agents via Herdr (`knownAgents()` — e.g., Claude Code, Antigravity, Codex, Gemini CLI, Cursor, Pi, OpenCode) and lets you switch with one click.
- **3-stage tailoring pipeline:**
  1. **Job Reviewer** — extracts role requirements, ATS keywords, expectations, and implicit signals (`job-analysis.md`).
  2. **Fit Reviewer** — maps requirements against your real experience, highlights differentiators, flags gaps, and gives an Apply/Pass verdict (`fit-assessment.md`).
  3. **Resume & Cover Letter Writer** — produces an ATS-friendly tailored resume (`resume.md`) and a concise 250–350 word cover letter (`cover-letter.md`) without fabricating titles, dates, or metrics.
- **Recent Applications tracker:** Lists your saved application folders with status badges for each of the 4 deliverables and opens any folder in a new tab on click.
- **Built-in LLM-agnostic step tracing (`agent_logger.py` + `view_trace.py`):** Logs every pipeline launch and stage (`job-reviewer`, `fit-reviewer`, `resume-writer`) to append-only JSONL under `<output-folder>/logs/`, with a dedicated **Traces** tab to inspect colored execution trees in one click.

## Requirements

- [Herdr](https://herdr.dev) desktop app
- At least one supported coding agent CLI installed locally
- Python 3 (optional — stdlib only, used for JSONL step logging and trace tree inspection)
- Three local career inputs (any format your coding agent can read — Markdown, PDF, TXT, DOCX, etc.):
  1. **Resume** — a copy of your current resume
  2. **Professional Profile** — your career summary, bio, framing rules, or positioning notes
  3. **Current Job & Work Context** — one or more files or folders covering your current role, projects, and achievements

## Installation

### Option 1: Copy directly
```sh
git clone https://github.com/ginocbjr/herdr-job-tailor.git
cp -r herdr-job-tailor/mods/job-tailor ~/.config/herdr-app/mods/job-tailor
herdr-app check ~/.config/herdr-app/mods/job-tailor
```

### Option 2: Ask your Herdr agent
Once public, point your agent at this repository and ask it to install the `job-tailor` mod (see [`RECIPE.md`](RECIPE.md) for the full specification).

## Usage

1. Open the Herdr Command Palette (`Cmd+Shift+P` on macOS, `Ctrl+Shift+P` on Linux/Windows).
2. Run **Job Tailor — Resume & Cover Letter** (under the **Career** group).
3. On first run, complete the **Setup** tab:
   - Pick your **Resume** file.
   - Pick your **Professional Profile** file.
   - Add one or more **Current Job & Work Context** files or folders.
   - Optionally change the **Output Folder** (defaults to `<resume folder>/applications`) and select your preferred **Coding Agent**.
4. Switch to the **Tailor** tab, paste a job posting URL or raw job description, optionally set a folder slug (e.g. `acme-staff-ai-engineer`), and click **Run 3-Stage Pipeline** (or press `Enter`).

A new terminal tab opens running your chosen coding agent. When finished, all four files are saved under `<output-folder>/<slug>/`:

| File | Description |
| :--- | :--- |
| `job-analysis.md` | Structured breakdown of requirements, ATS keywords, and role signals |
| `fit-assessment.md` | Fit verdict, requirement-to-evidence matrix, differentiators, and gaps |
| `resume.md` | Tailored, ATS-friendly Markdown resume |
| `cover-letter.md` | Concise, role-specific cover letter (250–350 words) |

## Rebuilding or Customizing

See [`RECIPE.md`](RECIPE.md) for the complete UI, behavior, and Herdr API specification so any agent can rebuild or adapt this mod from scratch.
