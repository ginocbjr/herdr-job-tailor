// Job Tailor: paste a job posting URL (or JD text) to run a 3-stage
// resume & cover letter tailoring pipeline using any installed coding agent.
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
  shared,
  setShared,
  knownAgents,
  pickFiles,
  pickFolder,
} from "herdr";
import * as fs from "fs/promises";

const CONFIG_KEY = "job-tailor.config";
const AGENTS_CACHE_KEY = "job-tailor.agents";

const EXPECTED_FILES = [
  { key: "job-analysis.md", label: "Analysis" },
  { key: "fit-assessment.md", label: "Fit" },
  { key: "resume.md", label: "Resume" },
  { key: "cover-letter.md", label: "Cover Letter" },
];

function defaultConfig() {
  return {
    resumePath: "",
    profilePath: "",
    contextPaths: [],
    outputDir: "",
    agentKey: "",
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
  };
}

function isConfigComplete(cfg) {
  return Boolean(
    cfg.resumePath.trim() &&
      cfg.profilePath.trim() &&
      cfg.contextPaths.length > 0
  );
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

function resolvedWorkDir(cfg) {
  if (cfg.outputDir.trim()) return dirname(cfg.outputDir.trim());
  if (cfg.resumePath.trim()) return dirname(cfg.resumePath.trim());
  return home();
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

function buildPrompt(urlText, slugText, cfg) {
  const outRoot = resolvedOutputDir(cfg);
  const slug = slugText.trim();
  const targetDir = slug ? `${outRoot}/${slug}` : `${outRoot}/<company>-<role>`;
  const contextList = cfg.contextPaths.map((p) => `  - ${p}`).join("\n");

  return [
    "Run a 3-stage resume & cover letter tailoring pipeline for the job posting below.",
    "Execute the 3 stages sequentially (use subagents if your environment supports them, otherwise run each stage thoroughly in order) and save all 4 markdown deliverables.",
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
    "## Final Handoff",
    "Summarize the Fit Verdict, top 3 tailored angles, any [TBD] placeholders needing human input, and list the paths to all 4 generated files.",
  ].join("\n");
}

export default class JobTailor extends View {
  init(_props, cx) {
    this.config = loadConfig();
    this.view = isConfigComplete(this.config) ? "tailor" : "setup";
    this.urlText = "";
    this.slugText = "";
    this.error = null;
    this.apps = [];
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
        const entries = await fs.readdir(outDir, { withFileTypes: true });
        const dirs = entries.filter(
          (e) => e.isDirectory() && !e.name.startsWith(".")
        );
        const loaded = [];
        for (const d of dirs.slice(0, 12)) {
          const dirPath = `${outDir}/${d.name}`;
          let files = [];
          try {
            files = await fs.readdir(dirPath);
          } catch {
            files = [];
          }
          const fileSet = new Set(files);
          loaded.push({
            slug: d.name,
            path: dirPath,
            present: EXPECTED_FILES.map((f) => ({
              ...f,
              ok: fileSet.has(f.key),
            })),
          });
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
    const prompt = buildPrompt(raw, slug, this.config);
    const title = tabTitleFor(raw, slug);
    const workDir = resolvedWorkDir(this.config);

    const existingSpace = spaces().find(
      (s) => !s.machine && s.folder === workDir
    );

    const args = {
      name: title,
      folder: workDir,
      argv: agent.run,
      task: prompt,
    };
    if (existingSpace) {
      args.space = existingSpace.id;
    }

    const p = props() ?? {};
    if (p.overlay) closeOverlay(p.overlay);

    run("tab.new", args);
    notify({
      title: "Job Tailor started",
      body: `Running 3-stage pipeline in ${title} via ${agent.name}`,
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
          .items_center()
          .child(stageChip("1", "Job Reviewer"))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(stageChip("2", "Fit Reviewer"))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(stageChip("3", "Resume & Cover Letter"))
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
                  }`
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
            this.renderButton("jt-run", "Run 3-Stage Pipeline", true, (_e, cx) =>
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
                    .child(
                      div()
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
                      ? `3-stage resume & cover letter pipeline via ${activeAgent.name}`
                      : "3-stage resume & cover letter pipeline"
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
        this.view === "setup" ? this.renderSetup(t) : this.renderTailor(t, p)
      );
  }
}
