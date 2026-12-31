"""One short-lived, tool-free Hermes process. Never connect to a gateway."""
import contextlib
import json
import os
from pathlib import Path
import runpy
import sys


def emit(**data):
    print(json.dumps(data), file=sys.__stdout__, flush=True)


def reviewer(packet, token, base):
    from run_agent import AIAgent

    agent = AIAgent(
        model=packet["model"], provider="openai-codex", api_key=token, base_url=base,
        api_mode="codex_responses", reasoning_config={"enabled": True, "effort": packet["effort"]},
        **({"max_tokens": 2000} if packet.get("learning") else {}),
        enabled_toolsets=[], max_iterations=1, quiet_mode=True, skip_memory=True,
        skip_context_files=True, skip_background_review=True, save_trajectories=False,
        load_soul_identity=False, run_budget_seconds=900, fallback_model=None,
        cwd=os.getcwd(),
    )
    if agent.tools or agent.valid_tool_names:
        raise PermissionError("Unexpected tools")
    if agent.model != packet["model"] or agent.reasoning_config.get("effort") != packet["effort"]:
        raise ValueError("Model mismatch")
    return agent


@contextlib.contextmanager
def shared_connection():
    """Use the same profile and inherited pool as Settings only during auth lookup."""
    from hermes_constants import set_hermes_home_override, reset_hermes_home_override

    # Hermes resolves the profile through its context and the inherited root
    # through HERMES_HOME. This single-request process restores both before inference.
    profile = os.environ["STACKATO_AUTH_HOME"]
    previous = os.environ["HERMES_HOME"]
    scope = set_hermes_home_override(profile)
    try:
        os.environ["HERMES_HOME"] = profile
        yield
    finally:
        os.environ["HERMES_HOME"] = previous
        reset_hermes_home_override(scope)


def run():
    from hermes_constants import get_hermes_home
    if Path(get_hermes_home()).resolve() != (Path.home()/".hermes").resolve():
        raise PermissionError("Unexpected home")
    request = json.load(sys.stdin)
    if request["action"] == "inspect":
        bridge = runpy.run_path(str(Path(__file__).resolve().parents[2]/"packages/hermes-client/bridge.py"))
        with shared_connection(), contextlib.redirect_stdout(sys.__stdout__):
            return bridge["codex_status"]()
    if request["action"] != "review":
        raise ValueError("Unsupported action")

    from agent.account_usage import _resolve_codex_usage_credentials
    with shared_connection():
        token, base, _ = _resolve_codex_usage_credentials(None, None)
    if not token:
        raise ValueError("Login required")
    packet = request["packet"]
    agent = reviewer(packet, token, base)
    emit(kind="activity", message="Review started", usage={"tools": 0})
    result = agent.run_conversation(packet["text"])
    if any(m.get("tool_calls") for m in result.get("messages", [])):
        raise PermissionError("Unexpected tool")
    if agent.model != packet["model"] or not result.get("completed") or result.get("failed"):
        raise ValueError("Review incomplete")
    fields = {"input": "input", "output": "output", "reasoning": "reasoning",
              "cached": "cache_read", "cacheWrite": "cache_write"}
    usage = {key: getattr(agent, "session_"+attr+"_tokens", None) for key, attr in fields.items()}
    emit(kind="activity", message="Usage reported", usage={k:v for k,v in usage.items() if v is not None})
    emit(kind="done", text=result["final_response"])


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            run()
    except PermissionError:
        emit(kind="policy")
    except Exception as exc:
        emit(kind="error", limited="429" in str(exc))
