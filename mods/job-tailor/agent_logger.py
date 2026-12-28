#!/usr/bin/env python3
from __future__ import annotations

import argparse
import contextvars
import json
import sys
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

_current_span_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "agent_logger_current_span_id", default=None
)

SENSITIVE_KEYS = ("api_key", "apikey", "authorization", "token", "secret", "password")


def _sanitize(value: Any, max_str_len: int = 2000) -> Any:
    """Redact likely secrets and truncate oversized strings."""
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for k, v in value.items():
            if any(s in str(k).lower() for s in SENSITIVE_KEYS):
                sanitized[str(k)] = "[REDACTED]"
            else:
                sanitized[str(k)] = _sanitize(v, max_str_len)
        return sanitized
    if isinstance(value, list):
        return [_sanitize(item, max_str_len) for item in value]
    if isinstance(value, str) and len(value) > max_str_len:
        return f"{value[:max_str_len]}... [truncated {len(value) - max_str_len} chars]"
    return value


def _parse_json_or_str(raw: str | None) -> Any:
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return raw


def _parse_json_dict(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    parsed = _parse_json_or_str(raw)
    if isinstance(parsed, dict):
        return parsed
    return {"value": parsed}


@dataclass
class StepHandle:
    """Mutable handle yielded inside `with logger.step(...)` to attach outputs/metrics."""

    trace_id: str
    span_id: str
    parent_span_id: str | None
    step_type: str
    name: str
    agent: str
    input: Any = None
    output: Any = None
    metrics: dict[str, Any] = field(default_factory=dict)
    metadata: dict[str, Any] = field(default_factory=dict)

    def set_output(self, output: Any) -> None:
        self.output = output

    def add_metrics(self, **kwargs: Any) -> None:
        """Attach provider-agnostic metrics, e.g. input_tokens, output_tokens, cost_usd."""
        self.metrics.update({k: v for k, v in kwargs.items() if v is not None})

    def add_metadata(self, **kwargs: Any) -> None:
        """Attach arbitrary tags, e.g. provider, model, temperature, recipe_id."""
        self.metadata.update({k: v for k, v in kwargs.items() if v is not None})


class AgentLogger:
    """Append-only JSONL logger for LLM-agnostic agentic traces."""

    def __init__(
        self,
        log_dir: str | Path = "logs",
        trace_id: str | None = None,
        agent: str = "main",
        max_str_len: int = 2000,
    ) -> None:
        self.trace_id = trace_id or f"run_{uuid.uuid4().hex[:12]}"
        self.agent = agent
        self.max_str_len = max_str_len
        self.log_dir = Path(log_dir)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.log_path = self.log_dir / f"{self.trace_id}.jsonl"

    def child(self, agent: str) -> AgentLogger:
        """Create a subagent logger sharing the same trace_id and log file."""
        return AgentLogger(
            log_dir=self.log_dir,
            trace_id=self.trace_id,
            agent=agent,
            max_str_len=self.max_str_len,
        )

    @contextmanager
    def step(
        self,
        step_type: str,
        name: str,
        *,
        input: Any = None,
        metadata: dict[str, Any] | None = None,
    ) -> Iterator[StepHandle]:
        """
        Trace a single agentic step (e.g. 'llm_call', 'tool_call', 'routing', 'state_update').
        Automatically captures timing, nesting (parent_span_id), and exceptions.
        """
        parent_id = _current_span_id.get()
        span_id = f"step_{uuid.uuid4().hex[:8]}"
        token = _current_span_id.set(span_id)

        handle = StepHandle(
            trace_id=self.trace_id,
            span_id=span_id,
            parent_span_id=parent_id,
            step_type=step_type,
            name=name,
            agent=self.agent,
            input=input,
            metadata=dict(metadata or {}),
        )

        started_at = datetime.now(timezone.utc).isoformat()
        t0 = time.perf_counter()
        error_info: dict[str, str] | None = None

        try:
            yield handle
        except BaseException as exc:
            error_info = {"type": type(exc).__name__, "message": str(exc)}
            raise
        finally:
            duration_ms = round((time.perf_counter() - t0) * 1000, 2)
            _current_span_id.reset(token)

            record = {
                "trace_id": handle.trace_id,
                "span_id": handle.span_id,
                "parent_span_id": handle.parent_span_id,
                "timestamp": started_at,
                "duration_ms": duration_ms,
                "agent": handle.agent,
                "step_type": handle.step_type,
                "name": handle.name,
                "status": "error" if error_info else "ok",
                "input": _sanitize(handle.input, self.max_str_len),
                "output": _sanitize(handle.output, self.max_str_len),
                "metrics": handle.metrics,
                "metadata": _sanitize(handle.metadata, self.max_str_len),
                "error": error_info,
            }
            self._write(record)

    def _write(self, record: dict[str, Any]) -> None:
        line = json.dumps(record, ensure_ascii=False, default=str)
        with self.log_path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
            f.flush()


def _cli_start(args: argparse.Namespace) -> int:
    log_dir = Path(args.log_dir)
    pending_dir = log_dir / ".pending"
    pending_dir.mkdir(parents=True, exist_ok=True)

    span_id = args.span_id or f"step_{uuid.uuid4().hex[:8]}"
    payload = {
        "trace_id": args.trace_id,
        "span_id": span_id,
        "parent_span_id": args.parent_span_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "started_epoch": time.time(),
        "agent": args.agent,
        "step_type": args.step_type,
        "name": args.name,
        "input": _parse_json_or_str(args.input),
        "metadata": _parse_json_dict(args.metadata),
    }
    pending_file = pending_dir / f"{span_id}.json"
    pending_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(span_id)
    return 0


def _cli_end(args: argparse.Namespace) -> int:
    log_dir = Path(args.log_dir)
    pending_file = log_dir / ".pending" / f"{args.span_id}.json"
    if not pending_file.exists():
        print(f"Pending span not found: {args.span_id}", file=sys.stderr)
        return 1

    pending = json.loads(pending_file.read_text(encoding="utf-8"))
    duration_ms = round(max(0.0, (time.time() - float(pending["started_epoch"])) * 1000), 2)

    metadata = dict(pending.get("metadata") or {})
    metadata.update(_parse_json_dict(args.metadata))

    error_info: dict[str, str] | None = None
    status = args.status
    if args.error:
        status = "error"
        error_info = {"type": args.error_type, "message": args.error}
    elif status == "error":
        error_info = {"type": args.error_type, "message": "Step failed"}

    logger = AgentLogger(log_dir=log_dir, trace_id=pending["trace_id"], agent=pending["agent"])
    record = {
        "trace_id": pending["trace_id"],
        "span_id": pending["span_id"],
        "parent_span_id": pending.get("parent_span_id"),
        "timestamp": pending["timestamp"],
        "duration_ms": duration_ms,
        "agent": pending["agent"],
        "step_type": pending["step_type"],
        "name": pending["name"],
        "status": status,
        "input": _sanitize(pending.get("input"), logger.max_str_len),
        "output": _sanitize(_parse_json_or_str(args.output), logger.max_str_len),
        "metrics": _parse_json_dict(args.metrics),
        "metadata": _sanitize(metadata, logger.max_str_len),
        "error": error_info,
    }
    logger._write(record)
    try:
        pending_file.unlink()
    except OSError:
        pass
    return 0


def _cli_log(args: argparse.Namespace) -> int:
    log_dir = Path(args.log_dir)
    span_id = args.span_id or f"step_{uuid.uuid4().hex[:8]}"

    error_info: dict[str, str] | None = None
    status = args.status
    if args.error:
        status = "error"
        error_info = {"type": args.error_type, "message": args.error}
    elif status == "error":
        error_info = {"type": args.error_type, "message": "Step failed"}

    logger = AgentLogger(log_dir=log_dir, trace_id=args.trace_id, agent=args.agent)
    record = {
        "trace_id": args.trace_id,
        "span_id": span_id,
        "parent_span_id": args.parent_span_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "duration_ms": round(float(args.duration_ms), 2),
        "agent": args.agent,
        "step_type": args.step_type,
        "name": args.name,
        "status": status,
        "input": _sanitize(_parse_json_or_str(args.input), logger.max_str_len),
        "output": _sanitize(_parse_json_or_str(args.output), logger.max_str_len),
        "metrics": _parse_json_dict(args.metrics),
        "metadata": _sanitize(_parse_json_dict(args.metadata), logger.max_str_len),
        "error": error_info,
    }
    logger._write(record)
    print(span_id)
    return 0


def cli_main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="CLI entrypoint for LLM-agnostic JSONL agentic step logging."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_start = sub.add_parser("start", help="Start a timed span and print its span_id.")
    p_start.add_argument("--log-dir", default="logs")
    p_start.add_argument("--trace-id", required=True)
    p_start.add_argument("--span-id", default=None)
    p_start.add_argument("--parent-span-id", default=None)
    p_start.add_argument("--agent", default="main")
    p_start.add_argument("--step-type", required=True)
    p_start.add_argument("--name", required=True)
    p_start.add_argument("--input", default=None)
    p_start.add_argument("--metadata", default=None)
    p_start.set_defaults(func=_cli_start)

    p_end = sub.add_parser("end", help="Finish a pending span and append it to the trace.")
    p_end.add_argument("--log-dir", default="logs")
    p_end.add_argument("--span-id", required=True)
    p_end.add_argument("--status", choices=["ok", "error"], default="ok")
    p_end.add_argument("--output", default=None)
    p_end.add_argument("--metrics", default=None)
    p_end.add_argument("--metadata", default=None)
    p_end.add_argument("--error", default=None)
    p_end.add_argument("--error-type", default="Error")
    p_end.set_defaults(func=_cli_end)

    p_log = sub.add_parser("log", help="Append a single completed step record.")
    p_log.add_argument("--log-dir", default="logs")
    p_log.add_argument("--trace-id", required=True)
    p_log.add_argument("--span-id", default=None)
    p_log.add_argument("--parent-span-id", default=None)
    p_log.add_argument("--agent", default="main")
    p_log.add_argument("--step-type", required=True)
    p_log.add_argument("--name", required=True)
    p_log.add_argument("--status", choices=["ok", "error"], default="ok")
    p_log.add_argument("--duration-ms", type=float, default=0.0)
    p_log.add_argument("--input", default=None)
    p_log.add_argument("--output", default=None)
    p_log.add_argument("--metrics", default=None)
    p_log.add_argument("--metadata", default=None)
    p_log.add_argument("--error", default=None)
    p_log.add_argument("--error-type", default="Error")
    p_log.set_defaults(func=_cli_log)

    parsed = parser.parse_args(argv)
    return int(parsed.func(parsed))


if __name__ == "__main__":
    raise SystemExit(cli_main())
