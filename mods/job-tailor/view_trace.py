#!/usr/bin/env python3
"""CLI summary and tree viewer for JSONL agentic step traces."""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any


class Ansi:
    RESET = "\033[0m"
    BOLD = "\033[1m"
    DIM = "\033[2m"
    GREEN = "\033[32m"
    RED = "\033[31m"
    YELLOW = "\033[33m"
    CYAN = "\033[36m"
    MAGENTA = "\033[35m"

    def __init__(self, enabled: bool) -> None:
        self.enabled = enabled

    def wrap(self, text: str, *codes: str) -> str:
        if not self.enabled or not codes:
            return text
        return f"{''.join(codes)}{text}{self.RESET}"


def resolve_trace_path(target: str) -> Path:
    path = Path(target)
    if path.is_dir():
        candidates = sorted(
            path.glob("*.jsonl"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        if not candidates:
            raise FileNotFoundError(f"No .jsonl files found in directory: {path}")
        return candidates[0]
    if not path.exists():
        raise FileNotFoundError(f"Trace file not found: {path}")
    return path


def load_records(path: Path) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for lineno, raw in enumerate(f, start=1):
            raw = raw.strip()
            if not raw:
                continue
            try:
                records.append(json.loads(raw))
            except json.JSONDecodeError as exc:
                print(
                    f"Warning: skipping malformed JSON on line {lineno}: {exc}",
                    file=sys.stderr,
                )
    return records


def format_duration(ms: float | int | None) -> str:
    if ms is None:
        return "-"
    if ms >= 1000:
        return f"{ms / 1000:.2f}s"
    return f"{ms:.1f}ms"


def compact_preview(value: Any, max_len: int = 100) -> str:
    if value is None:
        return "null"
    text = json.dumps(value, ensure_ascii=False)
    if len(text) > max_len:
        return text[: max_len - 3] + "..."
    return text


def render_summary(records: list[dict[str, Any]], path: Path, c: Ansi) -> None:
    trace_ids = {r.get("trace_id", "unknown") for r in records}
    agents = sorted({str(r.get("agent", "main")) for r in records})
    ok_count = sum(1 for r in records if r.get("status") == "ok")
    err_count = sum(1 for r in records if r.get("status") == "error")

    total_in_tokens = 0
    total_out_tokens = 0
    total_cost = 0.0
    has_tokens = False
    has_cost = False

    for r in records:
        metrics = r.get("metrics") or {}
        if "input_tokens" in metrics and isinstance(metrics["input_tokens"], (int, float)):
            total_in_tokens += int(metrics["input_tokens"])
            has_tokens = True
        if "output_tokens" in metrics and isinstance(metrics["output_tokens"], (int, float)):
            total_out_tokens += int(metrics["output_tokens"])
            has_tokens = True
        if "cost_usd" in metrics and isinstance(metrics["cost_usd"], (int, float)):
            total_cost += float(metrics["cost_usd"])
            has_cost = True

    span_ids = {r.get("span_id") for r in records}
    roots = [r for r in records if r.get("parent_span_id") not in span_ids]
    root_duration = sum(float(r.get("duration_ms") or 0) for r in roots)

    status_badge = (
        c.wrap(f"{err_count} error(s)", Ansi.RED, Ansi.BOLD)
        if err_count
        else c.wrap("all ok", Ansi.GREEN, Ansi.BOLD)
    )

    print(c.wrap(f"Trace: {', '.join(sorted(trace_ids))}", Ansi.BOLD))
    print(f"File:     {path}")
    print(f"Steps:    {len(records)} ({ok_count} ok, {status_badge})")
    print(f"Duration: {format_duration(root_duration)}")
    print(f"Agents:   {', '.join(agents)}")
    if has_tokens:
        print(
            f"Tokens:   {total_in_tokens:,} in / {total_out_tokens:,} out "
            f"({total_in_tokens + total_out_tokens:,} total)"
        )
    if has_cost:
        print(f"Cost:     ${total_cost:.6f}")
    print()


def render_tree(
    records: list[dict[str, Any]],
    c: Ansi,
    *,
    verbose: bool = False,
) -> None:
    by_id: dict[str, dict[str, Any]] = {}
    children: dict[str | None, list[dict[str, Any]]] = defaultdict(list)

    for r in records:
        sid = r.get("span_id")
        if sid:
            by_id[sid] = r

    for r in records:
        pid = r.get("parent_span_id")
        parent_key = pid if pid in by_id else None
        children[parent_key].append(r)

    for siblings in children.values():
        siblings.sort(key=lambda r: str(r.get("timestamp", "")))

    def _walk(node: dict[str, Any], prefix: str, is_last: bool, is_root: bool) -> None:
        connector = "" if is_root else ("└── " if is_last else "├── ")
        status = node.get("status", "ok")
        icon = (
            c.wrap("✗", Ansi.RED, Ansi.BOLD)
            if status == "error"
            else c.wrap("✓", Ansi.GREEN)
        )

        agent = c.wrap(f"[{node.get('agent', 'main')}]", Ansi.MAGENTA)
        step_type = c.wrap(str(node.get("step_type", "step")), Ansi.CYAN)
        name = c.wrap(str(node.get("name", "")), Ansi.BOLD)
        duration = c.wrap(format_duration(node.get("duration_ms")), Ansi.YELLOW)
        span_id = c.wrap(str(node.get("span_id", "")), Ansi.DIM)

        extras: list[str] = []
        meta = node.get("metadata") or {}
        if meta.get("model"):
            model_label = (
                f"{meta['provider']}/{meta['model']}"
                if meta.get("provider")
                else str(meta["model"])
            )
            extras.append(model_label)

        metrics = node.get("metrics") or {}
        in_tok = metrics.get("input_tokens")
        out_tok = metrics.get("output_tokens")
        if in_tok is not None or out_tok is not None:
            extras.append(f"tok={in_tok or 0}/{out_tok or 0}")
        if metrics.get("cost_usd") is not None:
            extras.append(f"${float(metrics['cost_usd']):.4f}")

        extra_str = c.wrap(f" ({', '.join(extras)})", Ansi.DIM) if extras else ""
        print(f"{prefix}{connector}{icon} {agent} {step_type}:{name} {duration}{extra_str}  {span_id}")

        child_prefix = prefix if is_root else prefix + ("    " if is_last else "│   ")

        err = node.get("error")
        if err:
            err_msg = f"{err.get('type', 'Error')}: {err.get('message', '')}"
            print(f"{child_prefix}{c.wrap('error: ' + err_msg, Ansi.RED)}")

        if verbose:
            if node.get("input") is not None:
                print(
                    f"{child_prefix}{c.wrap('in:  ', Ansi.DIM)}"
                    f"{compact_preview(node.get('input'))}"
                )
            if node.get("output") is not None:
                print(
                    f"{child_prefix}{c.wrap('out: ', Ansi.DIM)}"
                    f"{compact_preview(node.get('output'))}"
                )

        kids = children.get(node.get("span_id"), [])
        for idx, kid in enumerate(kids):
            _walk(kid, child_prefix, idx == len(kids) - 1, is_root=False)

    roots = children.get(None, [])
    for idx, root in enumerate(roots):
        _walk(root, "", idx == len(roots) - 1, is_root=True)


def render_errors_only(records: list[dict[str, Any]], c: Ansi) -> None:
    errors = [r for r in records if r.get("status") == "error"]
    if not errors:
        print(c.wrap("No errors in this trace.", Ansi.GREEN))
        return
    for r in errors:
        err = r.get("error") or {}
        print(
            f"{c.wrap('✗', Ansi.RED, Ansi.BOLD)} "
            f"[{r.get('agent')}] {r.get('step_type')}:{r.get('name')} "
            f"({r.get('span_id')}, {format_duration(r.get('duration_ms'))})"
        )
        err_msg = f"{err.get('type', 'Error')}: {err.get('message', '')}"
        print(f"  {c.wrap(err_msg, Ansi.RED)}")
        if r.get("input") is not None:
            print(f"  input: {compact_preview(r.get('input'), max_len=160)}")


def inspect_step(records: list[dict[str, Any]], span_id: str) -> int:
    for r in records:
        if r.get("span_id") == span_id:
            print(json.dumps(r, indent=2, ensure_ascii=False))
            return 0
    print(f"Step not found: {span_id}", file=sys.stderr)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Summarize and inspect JSONL agentic step traces."
    )
    parser.add_argument(
        "target",
        nargs="?",
        default="logs",
        help="Path to a .jsonl trace file or a directory (picks latest .jsonl). Default: logs",
    )
    parser.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="Show compact input/output previews under each step.",
    )
    parser.add_argument(
        "--errors-only",
        action="store_true",
        help="Show only failed steps.",
    )
    parser.add_argument(
        "--step",
        metavar="SPAN_ID",
        help="Print full JSON for a single step by span_id.",
    )
    parser.add_argument(
        "--no-color",
        action="store_true",
        help="Disable ANSI color output.",
    )
    args = parser.parse_args()

    try:
        trace_path = resolve_trace_path(args.target)
    except FileNotFoundError as exc:
        print(str(exc), file=sys.stderr)
        return 1

    records = load_records(trace_path)
    if not records:
        print(f"No records found in {trace_path}", file=sys.stderr)
        return 1

    if args.step:
        return inspect_step(records, args.step)

    use_color = sys.stdout.isatty() and not args.no_color
    c = Ansi(use_color)

    render_summary(records, trace_path, c)
    if args.errors_only:
        render_errors_only(records, c)
    else:
        render_tree(records, c, verbose=args.verbose)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
