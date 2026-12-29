// Job Tailor: paste a job posting URL (or JD text) to run a 4-stage
// resume, cover letter & interview Q&A tailoring pipeline using any installed coding agent,
// with integrated LLM-agnostic JSONL step logging (agent_logger.py + view_trace.py).
// Minimum setup: (1) Resume, (2) Professional Profile, (3) Current Job / Work Context.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  run,
  props,
  closeOverlay,
  theme,
  spaces,
  notify,
  checking,
  home,
  appHome,
  shared,
  setShared,
  knownAgents,
  pickFiles,
  pickFolder,
  exec,
  readTextFile,
} from "herdr";
import * as fs from "fs/promises";

const CONFIG_KEY = "job-tailor.config";
const AGENTS_CACHE_KEY = "job-tailor.agents";

const EXPECTED_FILES = [
  { key: "job-analysis.md", label: "Analysis" },
  { key: "fit-assessment.md", label: "Fit" },
  { key: "resume.md", label: "Resume" },
  { key: "cover-letter.md", label: "Cover Letter" },
  { key: "interview-qa.md", label: "Q&A" },
];

function defaultConfig() {
  return {
    resumePath: "",
    profilePath: "",
    contextPaths: [],
    outputDir: "",
    agentKey: "",
    loggingEnabled: true,
  };
}

function loadConfig() {
  const saved = shared(CONFIG_KEY);
  if (!saved || typeof saved !== "object") return defaultConfig();
  return {
    resumePath: typeof saved.resumePath === "string" ? saved.resumePath : "",
    profilePath: typeof saved.profilePath === "string" ? saved.profilePath : "",
    contextPaths: Array.isArray(saved.contextPaths)
      ? saved.contextPaths.filter((p) => typeof p === "string" && p.length > 0)
      : [],
    outputDir: typeof saved.outputDir === "string" ? saved.outputDir : "",
    agentKey: typeof saved.agentKey === "string" ? saved.agentKey : "",
    loggingEnabled:
      typeof saved.loggingEnabled === "boolean" ? saved.loggingEnabled : true,
  };
}

function isConfigComplete(cfg) {
  return Boolean(
    cfg.resumePath.trim() &&
      cfg.profilePath.trim() &&
      cfg.contextPaths.length > 0
  );
}

function randomHex(len) {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function dirname(filePath) {
  const clean = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx > 0 ? clean.slice(0, idx) : clean;
}

function basename(filePath) {
  const clean = filePath.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function shortPath(p) {
  if (!p) return "";
  const h = home();
  if (h && p.startsWith(h)) return `~${p.slice(h.length)}`;
  return p;
}

function resolvedOutputDir(cfg) {
  if (cfg.outputDir.trim()) return cfg.outputDir.trim();
  if (cfg.resumePath.trim()) return `${dirname(cfg.resumePath.trim())}/applications`;
  return `${home()}/job-applications`;
}

function resolvedLogsDir(cfg) {
  return `${resolvedOutputDir(cfg)}/logs`;
}

function resolvedWorkDir(cfg) {
  if (cfg.outputDir.trim()) return dirname(cfg.outputDir.trim());
  if (cfg.resumePath.trim()) return dirname(cfg.resumePath.trim());
  return home();
}

function loggerScriptPath() {
  return `${appHome()}/mods/job-tailor/agent_logger.py`;
}

function viewerScriptPath() {
  return `${appHome()}/mods/job-tailor/view_trace.py`;
}

function formatDuration(ms) {
  if (typeof ms !== "number" || Number.isNaN(ms)) return "-";
  if (ms >= 60000) return `${(ms / 60000).toFixed(1)}m`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function shortTimestamp(iso) {
  if (!iso || typeof iso !== "string") return "";
  const m = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}Z` : iso.slice(0, 16);
}

function tabTitleFor(urlText, slugText) {
  const slug = slugText.trim();
  if (slug) return `Job: ${slug}`;
  try {
    const u = new URL(urlText.trim());
    return `Job: ${u.hostname.replace(/^www\./, "")}`;
  } catch {
    return "Job Tailor";
  }
}

function launchArgs(agent, prompt) {
  const isAgy =
    agent?.key === "antigravity" ||
    agent?.run?.[0] === "agy" ||
    (agent?.name ?? "").toLowerCase().includes("antigravity");
  if (isAgy) {
    return { argv: [...agent.run, "-i", prompt] };
  }
  return { argv: agent.run, task: prompt };
}

function buildPrompt(urlText, slugText, cfg, traceCtx) {
  const outRoot = resolvedOutputDir(cfg);
  const slug = slugText.trim();
  const targetDir = slug ? `${outRoot}/${slug}` : `${outRoot}/<company>-<role>`;
  const contextList = cfg.contextPaths.map((p) => `  - ${p}`).join("\n");

  const lines = [
    "Run a 4-stage resume, cover letter & interview prep tailoring pipeline for the job posting below.",
    "Execute the 4 stages sequentially (use subagents if your environment supports them, otherwise run each stage thoroughly in order) and save all 5 markdown deliverables.",
    "",
    "## Candidate Source Material (Read Before Writing)",
    `- **Resume:** ${cfg.resumePath}`,
    `- **Professional Profile:** ${cfg.profilePath}`,
    "- **Current Job / Work Context:**",
    contextList,
    "",
    "## Output Directory",
    slug
      ? `Save all deliverables in: ${targetDir}/`
      : `Derive a clean lowercase hyphenated slug (<company>-<role>) and save all deliverables in: ${targetDir}/`,
    "",
    "## Job Posting",
    urlText.trim(),
    "",
    "## Stage 1 — Job Posting Reviewer",
    "1. Retrieve the job description if a URL was provided. If the page is behind a login wall, anti-bot gate, or CAPTCHA, stop and ask the user to paste the job description text.",
    "2. Extract: company, role title, level/seniority, location/work arrangement, compensation (if listed), core responsibilities, 90-day/1-year expectations, must-have vs. nice-to-have skills, ATS keywords, and implicit signals (org maturity, leadership vs. hands-on balance, domain focus).",
    `3. Save structured analysis to ${targetDir}/job-analysis.md.`,
    "",
    "## Stage 2 — Profile Fit Reviewer",
    `1. Read ${targetDir}/job-analysis.md along with the candidate's resume, professional profile, and work context files.`,
    "2. Produce an honest, evidence-backed assessment:",
    "   - Overall Fit Verdict: Strong Fit / Moderate Fit / Stretch (2–3 sentence rationale).",
    "   - Requirement-to-Evidence Matrix: map each must-have and key nice-to-have to verified experience (or mark as Gap).",
    "   - Top Differentiators: 3–5 strongest angles to lead with.",
    "   - Gaps & Risk Mitigations: missing or weaker areas and how to frame them honestly without exaggeration.",
    "   - Recommendation: Apply / Apply with tailored positioning / Pass.",
    `3. Save to ${targetDir}/fit-assessment.md.`,
    "",
    "## Stage 3 — Resume & Cover Letter Writer",
    `1. Read ${targetDir}/job-analysis.md, ${targetDir}/fit-assessment.md, and all candidate source files.`,
    "2. Strictly preserve factual accuracy: never fabricate experience, titles, dates, or metrics. Mark optional metric placeholders clearly with [TBD: ...].",
    `3. Write ${targetDir}/resume.md: clean, ATS-friendly Markdown with tailored headline, executive summary, reordered/emphasized experience bullets mirroring the job's language naturally, and curated technical skills.`,
    `4. Write ${targetDir}/cover-letter.md: concise (3–4 short paragraphs, ~250–350 words), specific to the company and role, leading with top differentiators and addressing any key gap proactively if warranted.`,
    "",
    "## Stage 4 — Interview Prep Coach",
    `1. Read ${targetDir}/job-analysis.md, ${targetDir}/fit-assessment.md, ${targetDir}/resume.md, and all candidate source files.`,
    "2. Strictly preserve factual accuracy: base every model answer on verified candidate experience; never fabricate roles, projects, or metrics (mark optional metric placeholders clearly with [TBD: ...]).",
    `3. Write ${targetDir}/interview-qa.md with tailored interview questions and model answers grounded in the job description:`,
    "   - **Role & Technical / Domain Questions (5–7 Q&As):** tied directly to the JD's core responsibilities, must-have skills, and day-to-day scope; include key talking points and a concise, concrete model answer for each.",
    "   - **Behavioral & Leadership Questions (4–5 Q&As):** aligned to the role's seniority, org signals, and the candidate's top differentiators, using structured STAR (Situation, Task, Action, Result) answers.",
    "   - **Gap, Objection & Curveball Questions (3–4 Q&As):** probing the gaps or risks identified in fit-assessment.md, with honest, non-defensive framing that bridges to verified strengths.",
    "   - **Questions to Ask the Interviewer (3–5 questions):** tailored to the JD's implicit signals and 90-day/1-year expectations.",
  ];

  if (traceCtx) {
    lines.push(
      "",
      "## Step Logging (JSONL Trace)",
      `Log each stage to the shared trace using \`python3 "${traceCtx.loggerPath}"\`:`,
      `- Log dir: \`${traceCtx.logDir}\``,
      `- Trace ID: \`${traceCtx.traceId}\``,
      `- Parent span ID: \`${traceCtx.rootSpanId}\``,
      "Before each stage, run:",
      `\`SPAN_ID=$(python3 "${traceCtx.loggerPath}" start --log-dir "${traceCtx.logDir}" --trace-id "${traceCtx.traceId}" --parent-span-id "${traceCtx.rootSpanId}" --agent "<job-reviewer|fit-reviewer|resume-writer|interview-coach>" --step-type task --name "<stage-1-job-reviewer|stage-2-fit-reviewer|stage-3-resume-writer|stage-4-interview-coach>")\``,
      "After each stage completes (or fails), run:",
      `\`python3 "${traceCtx.loggerPath}" end --log-dir "${traceCtx.logDir}" --span-id "$SPAN_ID" --status ok --output "<brief summary or file path>"\` (use \`--status error --error "<reason>"\` on failure).`,
      "If you pause for user input (e.g. login wall/CAPTCHA), log a `human_in_loop` event with the `log` subcommand."
    );
  }

  lines.push(
    "",
    "## Final Handoff",
    "Summarize the Fit Verdict, top 3 tailored angles, key interview themes to prepare for, any [TBD] placeholders needing human input, and list the paths to all 5 generated files."
  );

  return lines.join("\n");
}

async function listDirNames(dir) {
  try {
    const entries = await fs.readdir(dir);
    if (Array.isArray(entries)) {
      return entries
        .map((e) => (typeof e === "string" ? e : e?.name))
        .filter((n) => typeof n === "string" && n.length > 0);
    }
  } catch {}
  try {
    const r = await exec("ls", ["-1", dir]);
    if (r.code === 0 && r.stdout) {
      return r.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } catch {}
  return null;
}

function summarizeTrace(filePath, rawText) {
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const records = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {}
  }
  if (records.length === 0) return null;

  const traceId = records[0].trace_id ?? basename(filePath).replace(/\.jsonl$/, "");
  const agentsSet = new Set();
  let okCount = 0;
  let errCount = 0;
  let title = "";
  let totalDuration = 0;
  let latestTs = "";
  let earliestTs = "";

  const spanIds = new Set(records.map((r) => r.span_id).filter(Boolean));
  for (const r of records) {
    if (r.agent) agentsSet.add(String(r.agent));
    if (r.status === "error") errCount++;
    else okCount++;
    if (!title && r.input && typeof r.input === "object" && r.input.title) {
      title = String(r.input.title);
    }
    if (typeof r.timestamp === "string") {
      if (!earliestTs || r.timestamp < earliestTs) earliestTs = r.timestamp;
      if (!latestTs || r.timestamp > latestTs) latestTs = r.timestamp;
    }
    if (!r.parent_span_id || !spanIds.has(r.parent_span_id)) {
      totalDuration += Number(r.duration_ms || 0);
    } else if (records.length > 1 && r.parent_span_id && Number(r.duration_ms || 0) > 0) {
      // If root launch span had 0ms duration, sum child durations as fallback
      totalDuration += Number(r.duration_ms || 0);
    }
  }

  return {
    traceId,
    filePath,
    title: title || traceId,
    stepCount: records.length,
    okCount,
    errCount,
    agents: Array.from(agentsSet),
    durationMs: totalDuration,
    startedAt: earliestTs,
    sortKey: latestTs || earliestTs || traceId,
  };
}

export default class JobTailor extends View {
  init(_props, cx) {
    this.config = loadConfig();
    this.view = isConfigComplete(this.config) ? "tailor" : "setup";
    this.urlText = "";
    this.slugText = "";
    this.error = null;
    this.apps = [];
    this.traces = [];
    this.activeField = "url";
    this.agents = Array.isArray(shared(AGENTS_CACHE_KEY))
      ? shared(AGENTS_CACHE_KEY)
      : [];
    this.agentsLoaded = this.agents.length > 0;

    this.urlInput = InputState.new({
      value: "",
      placeholder: "https://jobs.lever.co/... or paste job description",
    });
    this.slugInput = InputState.new({
      value: "",
      placeholder: "Optional folder slug, e.g. acme-staff-ai-engineer",
    });

    this.urlInput.on("change", (_e, cx) => {
      this.urlText = this.urlInput.value();
      this.error = null;
      cx.notify();
    });
    this.urlInput.on("submit", (_e, cx) => this.submit(cx));
    this.urlInput.on("focus", (_e, cx) => {
      this.activeField = "url";
      cx.notify();
    });

    this.slugInput.on("change", (_e, cx) => {
      this.slugText = this.slugInput.value();
      cx.notify();
    });
    this.slugInput.on("submit", (_e, cx) => this.submit(cx));
    this.slugInput.on("focus", (_e, cx) => {
      this.activeField = "slug";
      cx.notify();
    });

    this.handle = cx.focus_handle();
    if (this.view === "tailor") {
      this.urlInput.focus();
    } else {
      this.handle.focus();
    }

    if (!checking()) {
      if (this.view === "tailor") {
        cx.timer.after(200, () => this.urlInput.focus());
      }
      this.loadAgents(cx);
      this.loadApplications(cx);
      this.loadTraces(cx);
    }
  }

  async close() {
    this.urlInput?.release();
    this.slugInput?.release();
  }

  saveConfig(patch, cx) {
    this.config = { ...this.config, ...patch };
    setShared(CONFIG_KEY, this.config);
    this.error = null;
    this.loadApplications(cx);
    this.loadTraces(cx);
    cx?.notify();
  }

  loadAgents(cx) {
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents();
        const installed = list.filter((a) => a.installed);
        this.agents = installed;
        this.agentsLoaded = true;
        setShared(AGENTS_CACHE_KEY, installed);
        if (
          installed.length > 0 &&
          (!this.config.agentKey ||
            !installed.some((a) => a.key === this.config.agentKey))
        ) {
          this.config = { ...this.config, agentKey: installed[0].key };
          setShared(CONFIG_KEY, this.config);
        }
      } catch {
        this.agentsLoaded = true;
      }
      cx.notify();
    });
  }

  selectedAgent() {
    if (this.agents.length === 0) return null;
    return (
      this.agents.find((a) => a.key === this.config.agentKey) ?? this.agents[0]
    );
  }

  loadApplications(cx) {
    const outDir = resolvedOutputDir(this.config);
    cx.spawn(async (cx) => {
      try {
        const names = await listDirNames(outDir);
        if (!names) {
          this.apps = [];
          cx.notify();
          return;
        }
        const candidates = names.filter(
          (n) => !n.startsWith(".") && n !== "logs"
        );
        const loaded = [];
        for (const name of candidates.slice(0, 24)) {
          const dirPath = `${outDir}/${name}`;
          const files = await listDirNames(dirPath);
          if (!files) continue; // Not a directory
          const fileSet = new Set(files);
          loaded.push({
            slug: name,
            path: dirPath,
            present: EXPECTED_FILES.map((f) => ({
              ...f,
              ok: fileSet.has(f.key),
            })),
          });
          if (loaded.length >= 12) break;
        }
        loaded.sort((a, b) => a.slug.localeCompare(b.slug));
        this.apps = loaded;
        cx.notify();
      } catch {
        this.apps = [];
        cx.notify();
      }
    });
  }

  loadTraces(cx) {
    const logsDir = resolvedLogsDir(this.config);
    cx.spawn(async (cx) => {
      try {
        const names = await listDirNames(logsDir);
        if (!names) {
          this.traces = [];
          cx.notify();
          return;
        }
        const files = names
          .filter((n) => !n.startsWith(".") && n.endsWith(".jsonl"))
          .map((n) => `${logsDir}/${n}`);

        const summaries = [];
        for (const filePath of files.slice(0, 25)) {
          try {
            const text = await readTextFile(filePath);
            if (!text) continue;
            const summary = summarizeTrace(filePath, text);
            if (summary) summaries.push(summary);
          } catch {}
        }
        summaries.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
        this.traces = summaries.slice(0, 15);
        cx.notify();
      } catch {
        this.traces = [];
        cx.notify();
      }
    });
  }

  pickResume(cx) {
    cx.spawn(async (cx) => {
      try {
        const files = await pickFiles({ prompt: "Select Resume", multiple: false });
        if (files && files[0]) {
          this.saveConfig({ resumePath: files[0] }, cx);
        }
      } catch {}
    });
  }

  pickProfile(cx) {
    cx.spawn(async (cx) => {
      try {
        const files = await pickFiles({
          prompt: "Select Professional Profile",
          multiple: false,
        });
        if (files && files[0]) {
          this.saveConfig({ profilePath: files[0] }, cx);
        }
      } catch {}
    });
  }

  addContextFiles(cx) {
    cx.spawn(async (cx) => {
      try {
        const files = await pickFiles({
          prompt: "Add Work Context Files",
          multiple: true,
        });
        if (files && files.length > 0) {
          const merged = Array.from(
            new Set([...this.config.contextPaths, ...files])
          );
          this.saveConfig({ contextPaths: merged }, cx);
        }
      } catch {}
    });
  }

  addContextFolder(cx) {
    cx.spawn(async (cx) => {
      try {
        const folder = await pickFolder({ prompt: "Add Context Folder" });
        if (folder) {
          const merged = Array.from(
            new Set([...this.config.contextPaths, folder])
          );
          this.saveConfig({ contextPaths: merged }, cx);
        }
      } catch {}
    });
  }

  removeContextPath(target, cx) {
    this.saveConfig(
      { contextPaths: this.config.contextPaths.filter((p) => p !== target) },
      cx
    );
  }

  pickOutputDir(cx) {
    cx.spawn(async (cx) => {
      try {
        const folder = await pickFolder({ prompt: "Select Output Folder" });
        if (folder) {
          this.saveConfig({ outputDir: folder }, cx);
        }
      } catch {}
    });
  }

  switchView(next, cx) {
    this.view = next;
    this.error = null;
    if (next === "tailor") {
      this.urlInput.focus();
    } else {
      this.urlInput.blur();
      this.slugInput.blur();
      this.handle.focus();
      if (next === "traces") {
        this.loadTraces(cx);
      }
    }
    cx.notify();
  }

  submit(cx) {
    if (!isConfigComplete(this.config)) {
      this.error =
        "Complete Setup first: select your resume, professional profile, and work context.";
      this.view = "setup";
      cx?.notify();
      return;
    }

    const raw = (this.urlInput.value() ?? "").trim();
    if (!raw) {
      this.error = "Paste a job posting URL or job description first.";
      this.urlInput.focus();
      cx?.notify();
      return;
    }

    const agent = this.selectedAgent();
    if (!agent) {
      this.error =
        "No installed coding agent found. Install a supported agent (e.g. Claude Code, Codex, Gemini CLI, or agy).";
      cx?.notify();
      return;
    }

    const slug = (this.slugInput.value() ?? "").trim();
    const title = tabTitleFor(raw, slug);
    const workDir = resolvedWorkDir(this.config);

    let traceCtx = null;
    if (this.config.loggingEnabled) {
      const traceId = `run_${randomHex(12)}`;
      const rootSpanId = `step_${randomHex(8)}`;
      const logDir = resolvedLogsDir(this.config);
      const loggerPath = loggerScriptPath();
      traceCtx = { traceId, rootSpanId, logDir, loggerPath, agentKey: agent.key };

      exec("python3", [
        loggerPath,
        "log",
        "--log-dir",
        logDir,
        "--trace-id",
        traceId,
        "--span-id",
        rootSpanId,
        "--agent",
        "job-tailor-mod",
        "--step-type",
        "routing",
        "--name",
        "launch_pipeline",
        "--input",
        JSON.stringify({
          title,
          slug: slug || null,
          agent: agent.key,
          job_posting: raw.slice(0, 400),
        }),
        "--metadata",
        JSON.stringify({
          agent_name: agent.name,
          work_dir: workDir,
          output_dir: resolvedOutputDir(this.config),
        }),
      ]).catch(() => {});
    }

    const prompt = buildPrompt(raw, slug, this.config, traceCtx);

    const existingSpace = spaces().find(
      (s) => !s.machine && s.folder === workDir
    );

    const args = {
      name: title,
      folder: workDir,
      ...launchArgs(agent, prompt),
    };
    if (existingSpace) {
      args.space = existingSpace.id;
    }

    const p = props() ?? {};
    if (p.overlay) closeOverlay(p.overlay);

    run("tab.new", args);
    notify({
      title: "Job Tailor started",
      body: traceCtx
        ? `Running 4-stage pipeline in ${title} via ${agent.name} (${traceCtx.traceId})`
        : `Running 4-stage pipeline in ${title} via ${agent.name}`,
      level: "info",
    });
  }

  openAppFolder(app) {
    const p = props() ?? {};
    if (p.overlay) closeOverlay(p.overlay);
    run("tab.new", {
      name: app.slug,
      folder: app.path,
    });
  }

  openTrace(trace) {
    const p = props() ?? {};
    if (p.overlay) closeOverlay(p.overlay);
    run("tab.new", {
      name: `Trace: ${trace.traceId}`,
      folder: resolvedLogsDir(this.config),
      argv: ["python3", viewerScriptPath(), trace.filePath, "-v"],
    });
  }

  onKeyDown(e, cx) {
    const p = props() ?? {};
    if (e.key === "escape" && p.overlay) {
      closeOverlay(p.overlay);
      cx.stop_propagation();
    }
  }

  renderButton(id, text, primary, action) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(30)
      .px(12)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(primary ? t.solid : t.input)
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12)
      .font_medium()
      .cursor_pointer()
      .hover((s) => s.opacity(0.88))
      .on_click(action)
      .child(text);
  }

  renderSmallButton(id, text, action) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(24)
      .px(8)
      .items_center()
      .rounded(6)
      .border_1()
      .border_color(t.input)
      .bg(t.raised)
      .text_color(t.foreground)
      .text_size(11)
      .font_medium()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(action)
      .child(text);
  }

  renderSetup(t) {
    const cfg = this.config;
    const ready = isConfigComplete(cfg);
    const activeAgent = this.selectedAgent();

    const fileRow = (id, num, title, hint, pathValue, onPick, onClear) =>
      v_flex()
        .p(10)
        .rounded(8)
        .bg(t.background)
        .border_1()
        .border_color(pathValue ? t.border : t.input)
        .gap(6)
        .child(
          h_flex()
            .items_center()
            .justify_between()
            .gap(8)
            .child(
              h_flex()
                .items_center()
                .gap(6)
                .child(
                  div()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(pathValue ? t.selected : t.raised)
                    .text_size(10)
                    .font_semibold()
                    .text_color(pathValue ? t.accent : t.muted)
                    .child(num)
                )
                .child(
                  div()
                    .text_size(12)
                    .font_medium()
                    .text_color(t.foreground)
                    .child(title)
                )
            )
            .child(
              h_flex()
                .gap(6)
                .when(Boolean(pathValue), (el) =>
                  el.child(this.renderSmallButton(`${id}-clear`, "Clear", onClear))
                )
                .child(
                  this.renderSmallButton(
                    `${id}-pick`,
                    pathValue ? "Change" : "Pick File",
                    onPick
                  )
                )
            )
        )
        .child(
          div()
            .text_size(11)
            .text_color(pathValue ? t.muted : t.dim)
            .truncate()
            .child(pathValue ? shortPath(pathValue) : hint)
        );

    return v_flex()
      .flex_1()
      .min_h(0)
      .pt(12)
      .gap(8)
      .child(
        div()
          .text_size(11.5)
          .text_color(t.muted)
          .child(
            "Select your 3 career inputs below. Everything stays local — your coding agent reads them directly."
          )
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(8)
          .child(
            fileRow(
              "jt-resume",
              "1",
              "Resume (Required)",
              "Markdown, PDF, TXT, or DOCX copy of your current resume",
              cfg.resumePath,
              (_e, cx) => this.pickResume(cx),
              (_e, cx) => this.saveConfig({ resumePath: "" }, cx)
            )
          )
          .child(
            fileRow(
              "jt-profile",
              "2",
              "Professional Profile (Required)",
              "Career summary, bio, framing rules, or positioning notes",
              cfg.profilePath,
              (_e, cx) => this.pickProfile(cx),
              (_e, cx) => this.saveConfig({ profilePath: "" }, cx)
            )
          )
          .child(
            v_flex()
              .p(10)
              .rounded(8)
              .bg(t.background)
              .border_1()
              .border_color(cfg.contextPaths.length > 0 ? t.border : t.input)
              .gap(6)
              .child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .gap(8)
                  .child(
                    h_flex()
                      .items_center()
                      .gap(6)
                      .child(
                        div()
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .bg(cfg.contextPaths.length > 0 ? t.selected : t.raised)
                          .text_size(10)
                          .font_semibold()
                          .text_color(
                            cfg.contextPaths.length > 0 ? t.accent : t.muted
                          )
                          .child("3")
                      )
                      .child(
                        div()
                          .text_size(12)
                          .font_medium()
                          .text_color(t.foreground)
                          .child("Current Job & Work Context (Required)")
                      )
                  )
                  .child(
                    h_flex()
                      .gap(6)
                      .child(
                        this.renderSmallButton("jt-ctx-files", "+ Files", (_e, cx) =>
                          this.addContextFiles(cx)
                        )
                      )
                      .child(
                        this.renderSmallButton("jt-ctx-dir", "+ Folder", (_e, cx) =>
                          this.addContextFolder(cx)
                        )
                      )
                  )
              )
              .when(cfg.contextPaths.length === 0, (el) =>
                el.child(
                  div()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(
                      "Add 1+ files or a folder covering your current role, projects, and achievements"
                    )
                )
              )
              .when(cfg.contextPaths.length > 0, (el) =>
                el.child(
                  v_flex()
                    .gap(4)
                    .children(
                      cfg.contextPaths.map((p, i) =>
                        h_flex()
                          .id(`jt-ctx-${i}`)
                          .px(8)
                          .py(4)
                          .rounded(6)
                          .bg(t.raised)
                          .items_center()
                          .justify_between()
                          .gap(8)
                          .child(
                            div()
                              .flex_1()
                              .text_size(11)
                              .text_color(t.muted)
                              .truncate()
                              .child(shortPath(p))
                          )
                          .child(
                            div()
                              .id(`jt-ctx-rm-${i}`)
                              .px(4)
                              .text_size(11)
                              .text_color(t.dim)
                              .cursor_pointer()
                              .hover((s) => s.text_color(t.foreground))
                              .on_click((_e, cx) => this.removeContextPath(p, cx))
                              .child("×")
                          )
                      )
                    )
                )
              )
          )
          .child(
            v_flex()
              .p(10)
              .rounded(8)
              .bg(t.background)
              .border_1()
              .border_color(t.border)
              .gap(6)
              .child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .child(
                    div()
                      .text_size(12)
                      .font_medium()
                      .text_color(t.foreground)
                      .child("Output Folder")
                  )
                  .child(
                    h_flex()
                      .gap(6)
                      .when(Boolean(cfg.outputDir), (el) =>
                        el.child(
                          this.renderSmallButton("jt-out-reset", "Default", (_e, cx) =>
                            this.saveConfig({ outputDir: "" }, cx)
                          )
                        )
                      )
                      .child(
                        this.renderSmallButton("jt-out-pick", "Change", (_e, cx) =>
                          this.pickOutputDir(cx)
                        )
                      )
                  )
              )
              .child(
                div()
                  .text_size(11)
                  .text_color(t.muted)
                  .truncate()
                  .child(shortPath(resolvedOutputDir(cfg)))
              )
          )
          .child(
            v_flex()
              .p(10)
              .rounded(8)
              .bg(t.background)
              .border_1()
              .border_color(t.border)
              .gap(6)
              .child(
                div()
                  .text_size(12)
                  .font_medium()
                  .text_color(t.foreground)
                  .child("Coding Agent")
              )
              .when(this.agents.length === 0, (el) =>
                el.child(
                  div()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(
                      this.agentsLoaded
                        ? "No installed coding agents detected. Install Claude Code, Codex, Gemini CLI, or agy."
                        : "Checking installed agents…"
                    )
                )
              )
              .when(this.agents.length > 0, (el) =>
                el.child(
                  h_flex()
                    .flex_wrap()
                    .gap(6)
                    .children(
                      this.agents.map((a) => {
                        const selected = activeAgent?.key === a.key;
                        return h_flex()
                          .id(`jt-agent-${a.key}`)
                          .px(8)
                          .py(4)
                          .rounded(6)
                          .gap(6)
                          .items_center()
                          .border_1()
                          .border_color(selected ? t.accent : t.border)
                          .bg(selected ? t.selected : t.raised)
                          .cursor_pointer()
                          .hover((s) => s.bg(selected ? t.selected : t.hover))
                          .on_click((_e, cx) =>
                            this.saveConfig({ agentKey: a.key }, cx)
                          )
                          .when(Boolean(a.icon), (el) =>
                            el.child(
                              a.tint
                                ? svg(a.icon)
                                    .size(12)
                                    .text_color(selected ? t.accent : t.foreground)
                                : image(a.icon).size(12)
                            )
                          )
                          .child(
                            div()
                              .text_size(11.5)
                              .text_color(selected ? t.accent : t.foreground)
                              .child(a.name)
                          );
                      })
                    )
                )
              )
          )
          .child(
            v_flex()
              .p(10)
              .rounded(8)
              .bg(t.background)
              .border_1()
              .border_color(t.border)
              .gap(6)
              .child(
                h_flex()
                  .items_center()
                  .justify_between()
                  .child(
                    div()
                      .text_size(12)
                      .font_medium()
                      .text_color(t.foreground)
                      .child("Agentic Step Logging (JSONL)")
                  )
                  .child(
                    h_flex()
                      .id("jt-toggle-logging")
                      .h(24)
                      .px(9)
                      .items_center()
                      .rounded(6)
                      .border_1()
                      .border_color(cfg.loggingEnabled ? t.accent : t.input)
                      .bg(cfg.loggingEnabled ? t.selected : t.raised)
                      .text_color(cfg.loggingEnabled ? t.accent : t.muted)
                      .text_size(11)
                      .font_medium()
                      .cursor_pointer()
                      .hover((s) => s.opacity(0.88))
                      .on_click((_e, cx) =>
                        this.saveConfig(
                          { loggingEnabled: !cfg.loggingEnabled },
                          cx
                        )
                      )
                      .child(cfg.loggingEnabled ? "Enabled" : "Disabled")
                  )
              )
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .truncate()
                  .child(
                    cfg.loggingEnabled
                      ? `Saves step traces to ${shortPath(resolvedLogsDir(cfg))}/`
                      : "Disabled — pipeline runs will not write JSONL traces"
                  )
              )
          )
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().text_size(11.5).text_color(t.blocked).child(this.error))
      )
      .child(
        h_flex()
          .pt(4)
          .items_center()
          .justify_between()
          .child(
            div()
              .text_size(11)
              .text_color(ready ? t.done : t.dim)
              .child(
                ready
                  ? "All 3 required inputs configured"
                  : "Set all 3 required inputs to start"
              )
          )
          .child(
            this.renderButton(
              "jt-setup-done",
              ready ? "Done — Go to Tailor" : "Back to Tailor",
              ready,
              (_e, cx) => this.switchView("tailor", cx)
            )
          )
      );
  }

  renderTraces(t) {
    const logsDir = resolvedLogsDir(this.config);

    return v_flex()
      .flex_1()
      .min_h(0)
      .pt(12)
      .gap(8)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            div()
              .flex_1()
              .text_size(11.5)
              .text_color(t.muted)
              .truncate()
              .child(`Trace Logs (${shortPath(logsDir)})`)
          )
          .child(
            this.renderSmallButton("jt-traces-refresh", "Refresh", (_e, cx) =>
              this.loadTraces(cx)
            )
          )
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(6)
          .when(this.traces.length === 0, (el) =>
            el.child(
              div()
                .p(12)
                .rounded(8)
                .bg(t.background)
                .border_1()
                .border_color(t.border)
                .text_size(11.5)
                .text_color(t.dim)
                .child(
                  "No trace logs yet. Run a pipeline with Agentic Step Logging enabled to inspect step trees here."
                )
            )
          )
          .children(
            this.traces.map((tr) =>
              v_flex()
                .id(`jt-trace-${tr.traceId}`)
                .px(10)
                .py(8)
                .rounded(8)
                .bg(t.background)
                .border_1()
                .border_color(t.border)
                .gap(4)
                .cursor_pointer()
                .hover((s) => s.bg(t.raised))
                .on_click(() => this.openTrace(tr))
                .child(
                  h_flex()
                    .items_center()
                    .justify_between()
                    .gap(8)
                    .child(
                      div()
                        .flex_1()
                        .text_size(12)
                        .font_medium()
                        .text_color(t.foreground)
                        .truncate()
                        .child(tr.title)
                    )
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(
                          div()
                            .px(6)
                            .py(2)
                            .rounded(4)
                            .bg(t.raised)
                            .text_size(10)
                            .text_color(t.muted)
                            .child(`${tr.stepCount} step${tr.stepCount === 1 ? "" : "s"}`)
                        )
                        .child(
                          div()
                            .px(6)
                            .py(2)
                            .rounded(4)
                            .bg(tr.errCount > 0 ? t.raised : t.selected)
                            .text_size(10)
                            .text_color(tr.errCount > 0 ? t.blocked : t.done)
                            .child(
                              tr.errCount > 0
                                ? `${tr.errCount} error${tr.errCount === 1 ? "" : "s"}`
                                : "all ok"
                            )
                        )
                    )
                )
                .child(
                  h_flex()
                    .items_center()
                    .justify_between()
                    .gap(8)
                    .child(
                      div()
                        .flex_1()
                        .text_size(10.5)
                        .text_color(t.dim)
                        .truncate()
                        .child(
                          `${tr.traceId} · ${tr.agents.join(", ")}`
                        )
                    )
                    .child(
                      div()
                        .text_size(10.5)
                        .text_color(t.dim)
                        .child(
                          `${formatDuration(tr.durationMs)} · ${shortTimestamp(
                            tr.startedAt
                          )}`
                        )
                    )
                )
            )
          )
      )
      .child(
        div()
          .text_size(10.5)
          .text_color(t.dim)
          .child("Click any trace to open its colored tree in view_trace.py.")
      );
  }

  renderTailor(t, p) {
    const cfg = this.config;
    const ready = isConfigComplete(cfg);
    const outDir = resolvedOutputDir(cfg);

    const label = (text) =>
      div()
        .pt(10)
        .pb(5)
        .text_size(11.5)
        .font_medium()
        .text_color(t.muted)
        .child(text);

    const stageChip = (num, text) =>
      h_flex()
        .px(8)
        .py(3)
        .rounded(6)
        .bg(t.raised)
        .border_1()
        .border_color(t.border)
        .gap(5)
        .items_center()
        .child(
          div().text_size(10.5).font_semibold().text_color(t.accent).child(num)
        )
        .child(div().text_size(11).text_color(t.muted).child(text));

    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        h_flex()
          .pt(10)
          .gap(6)
          .flex_wrap()
          .items_center()
          .child(stageChip("1", "Job Reviewer"))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(stageChip("2", "Fit Reviewer"))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(stageChip("3", "Resume & Letter"))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(stageChip("4", "Interview Q&A"))
      )
      .when(!ready, (el) =>
        el.child(
          h_flex()
            .mt(10)
            .px(10)
            .py(8)
            .rounded(8)
            .bg(t.raised)
            .border_1()
            .border_color(t.blocked)
            .items_center()
            .justify_between()
            .gap(8)
            .child(
              div()
                .text_size(11.5)
                .text_color(t.foreground)
                .child("Configure your resume, profile, and work context first.")
            )
            .child(
              this.renderSmallButton("jt-go-setup", "Open Setup →", (_e, cx) =>
                this.switchView("setup", cx)
              )
            )
        )
      )
      .when(ready, (el) =>
        el.child(
          h_flex()
            .pt(8)
            .gap(6)
            .items_center()
            .child(
              div()
                .text_size(10.5)
                .text_color(t.dim)
                .truncate()
                .child(
                  `Inputs: ${basename(cfg.resumePath)} · ${basename(
                    cfg.profilePath
                  )} · ${cfg.contextPaths.length} context item${
                    cfg.contextPaths.length === 1 ? "" : "s"
                  }${cfg.loggingEnabled ? " · JSONL trace on" : ""}`
                )
            )
        )
      )
      .child(label("Job Posting URL or Description"))
      .child(
        Input.new(this.urlInput)
          .h(36)
          .px(10)
          .rounded(8)
          .border_1()
          .border_color(this.activeField === "url" ? t.accent : t.input)
          .bg(t.background)
          .text_size(12.5)
          .text_color(t.foreground)
      )
      .child(label("Application Folder Slug (Optional)"))
      .child(
        Input.new(this.slugInput)
          .h(34)
          .px(10)
          .rounded(8)
          .border_1()
          .border_color(this.activeField === "slug" ? t.accent : t.input)
          .bg(t.background)
          .text_size(12.5)
          .text_color(t.foreground)
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          div().pt(8).text_size(11.5).text_color(t.blocked).child(this.error)
        )
      )
      .child(
        h_flex()
          .pt(12)
          .gap(8)
          .justify_end()
          .when(Boolean(p.overlay), (el) =>
            el.child(
              this.renderButton("jt-cancel", "Cancel", false, () =>
                closeOverlay(p.overlay)
              )
            )
          )
          .child(
            this.renderButton("jt-run", "Run 4-Stage Pipeline", true, (_e, cx) =>
              this.submit(cx)
            )
          )
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .pt(12)
          .child(
            h_flex()
              .pb(6)
              .items_center()
              .justify_between()
              .gap(8)
              .child(
                div()
                  .text_size(11.5)
                  .font_medium()
                  .text_color(t.muted)
                  .truncate()
                  .child(`Recent Applications (${shortPath(outDir)})`)
              )
              .child(
                div()
                  .text_size(10.5)
                  .text_color(t.dim)
                  .child(`${this.apps.length} saved`)
              )
          )
          .child(
            v_flex()
              .flex_1()
              .min_h(0)
              .overflow_y_scrollbar()
              .gap(6)
              .when(this.apps.length === 0, (el) =>
                el.child(
                  div()
                    .p(10)
                    .rounded(8)
                    .bg(t.background)
                    .border_1()
                    .border_color(t.border)
                    .text_size(11.5)
                    .text_color(t.dim)
                    .child(
                      "No tailored applications yet. Paste a job posting URL above to start."
                    )
                )
              )
              .children(
                this.apps.map((app) =>
                  h_flex()
                    .id(`jt-app-${app.slug}`)
                    .px(10)
                    .py(7)
                    .rounded(8)
                    .bg(t.background)
                    .border_1()
                    .border_color(t.border)
                    .items_center()
                    .justify_between()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.raised))
                    .on_click(() => this.openAppFolder(app))
                    .gap(8)
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .text_size(12)
                        .font_medium()
                        .text_color(t.foreground)
                        .truncate()
                        .child(app.slug)
                    )
                    .child(
                      h_flex()
                        .gap(4)
                        .children(
                          app.present.map((f) =>
                            div()
                              .px(6)
                              .py(2)
                              .rounded(4)
                              .bg(f.ok ? t.selected : t.raised)
                              .text_size(10)
                              .text_color(f.ok ? t.accent : t.dim)
                              .child(f.label)
                          )
                        )
                    )
                )
              )
          )
      );
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const ready = isConfigComplete(this.config);
    const activeAgent = this.selectedAgent();

    const navTab = (id, label, active, dotColor, action) =>
      h_flex()
        .id(id)
        .h(26)
        .px(10)
        .gap(6)
        .items_center()
        .rounded(6)
        .bg(active ? t.selected : t.raised)
        .border_1()
        .border_color(active ? t.accent : t.border)
        .text_size(11.5)
        .font_medium()
        .text_color(active ? t.accent : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(active ? t.selected : t.hover))
        .on_click(action)
        .when(Boolean(dotColor), (el) =>
          el.child(div().size(6).rounded(99).bg(dotColor))
        )
        .child(label);

    return v_flex()
      .id("job-tailor-root")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .size_full()
      .p(18)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(10)
          .child(
            v_flex()
              .gap(2)
              .child(div().text_size(15).font_semibold().child("Job Tailor"))
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child(
                    activeAgent
                      ? `4-stage resume, cover letter & interview Q&A via ${activeAgent.name}`
                      : "4-stage resume, cover letter & interview Q&A pipeline"
                  )
              )
          )
          .child(
            h_flex()
              .items_center()
              .gap(6)
              .child(
                navTab(
                  "jt-tab-tailor",
                  "Tailor",
                  this.view === "tailor",
                  null,
                  (_e, cx) => this.switchView("tailor", cx)
                )
              )
              .child(
                navTab(
                  "jt-tab-traces",
                  this.traces.length > 0
                    ? `Traces (${this.traces.length})`
                    : "Traces",
                  this.view === "traces",
                  null,
                  (_e, cx) => this.switchView("traces", cx)
                )
              )
              .child(
                navTab(
                  "jt-tab-setup",
                  "Setup",
                  this.view === "setup",
                  ready ? t.done : t.blocked,
                  (_e, cx) => this.switchView("setup", cx)
                )
              )
              .when(Boolean(p.overlay), (el) =>
                el.child(div().pl(4).text_size(11).text_color(t.dim).child("Esc"))
              )
          )
      )
      .child(
        this.view === "setup"
          ? this.renderSetup(t)
          : this.view === "traces"
          ? this.renderTraces(t)
          : this.renderTailor(t, p)
      );
  }
}
