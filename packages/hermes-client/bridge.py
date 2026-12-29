"""One profile-scoped local gateway connection per request, JSON lines over private pipes."""
import asyncio
import json
import os
import sys
import time
from pathlib import Path

def send(kind, **data):
    print(json.dumps(dict(kind=kind, **data)), flush=True)

CODEX = "openai-codex"


def codex_login():
    """Create one native device-code pool entry without importing CLI credentials."""
    import uuid
    from hermes_cli import auth, auth_codex as oauth
    from hermes_cli.auth_commands import _OAUTH_ADD_SPECS
    from agent.credential_pool import PooledCredential
    from hermes_constants import get_hermes_home

    if Path(get_hermes_home()).resolve() != (Path.home()/".hermes").resolve():
        raise RuntimeError("Expected shared Hermes home")
    issuer = "https://auth.openai.com"
    device = oauth._codex_request_device_code(issuer, oauth.CODEX_OAUTH_CLIENT_ID)
    send("device", url=issuer+"/codex/device", code=device["user_code"], expires=900)
    response = oauth._codex_poll_authorization_code(
        issuer, device_auth_id=device["device_auth_id"], user_code=device["user_code"],
        poll_interval=device["interval"])
    tokens = oauth._codex_exchange_authorization_code(issuer, oauth.CODEX_OAUTH_CLIENT_ID, response)
    if not tokens.get("access_token") or not tokens.get("refresh_token"):
        raise ValueError("Incomplete sign-in")
    spec = _OAUTH_ADD_SPECS[CODEX]
    creds = dict(tokens=tokens, last_refresh=auth._utc_now_z(), base_url=oauth._codex_base_url(),
                 source="device-code")
    entry = PooledCredential(provider=CODEX, id=uuid.uuid4().hex[:6], label="Stackato shared",
                             priority=0, source=spec.source(creds), auth_type=spec.auth_type,
                             access_token=spec.token(creds), **spec.fields(creds,CODEX))
    # Only replace a login previously created by this UI. Leave unrelated grants alone.
    rows = auth.read_credential_pool(CODEX)
    old = [r["id"] for r in rows if r.get("label") == entry.label]
    auth.write_credential_pool(CODEX, [entry.to_dict()]+[r for r in rows if r.get("id") not in old],
                               removed_ids=old)
    send("done", authenticated=True)


def codex_status():
    from hermes_cli.auth import read_credential_pool
    from hermes_cli.codex_models import _fetch_models_from_api
    from agent.account_usage import _resolve_codex_usage_credentials, _fetch_codex_account_usage_read_only
    from agent.credential_pool import _profile_owns_pool_provider

    rows = read_credential_pool(CODEX)
    result = dict(provider=CODEX, status="unauthenticated", models=[], windows=[],
                  inherited=not _profile_owns_pool_provider(CODEX), checked=int(time.time()*1000))
    if not any(r.get("access_token") for r in rows):
        return send("done", **result)
    result["status"]="unverified"
    if all((r.get("last_error_reset_at") or 0)>time.time() and r.get("last_error_code")==429 for r in rows):
        result["status"]="rate-limited"
        return send("done", **result)
    try:
        token, base, _ = _resolve_codex_usage_credentials(None,None)
        result["models"]=_fetch_models_from_api(token,base)
        if result["models"]:
            result["status"]="authenticated"
        snapshot=_fetch_codex_account_usage_read_only(base,token)
        if snapshot and not snapshot.unavailable_reason:
            result["plan"]=snapshot.plan
            for w in snapshot.windows:
                result["windows"].append(dict(label=w.label, used=w.used_percent,
                        reset=w.reset_at.isoformat() if w.reset_at else None, scope=w.scope))
                if w.scope=="account" and (w.used_percent or 0)>=100:
                    result["status"]="rate-limited"
    except Exception as exc:
        status=getattr(getattr(exc,"response",None),"status_code",None)
        if status==401:
            result["status"]="unauthenticated"
        elif result["status"]!="authenticated":
            result["status"]="rate-limited" if status==429 else "unverified"
    send("done", **result)

def transcript(snapshot):
    items=[]
    for msg in snapshot.get("messages", []):
        if msg.get("role") not in ("user", "assistant"):
            continue
        content = msg.get("content")
        if isinstance(content, list):
            content = "".join(str(x.get("text", "")) for x in content if isinstance(x,dict) and x.get("type")=="text")
        if isinstance(content, str) and content.strip():
            line = dict(role=msg["role"], text=content)
            stamp = msg.get("timestamp")
            if isinstance(stamp, (float, int)) and stamp > 0:
                line["at"] = round(stamp * 1000)
            items.append(line)
    return items

async def run(data):
    from hermes_constants import get_hermes_home
    if Path(get_hermes_home()).resolve() != Path(os.environ["HERMES_HOME"]).resolve():
        raise RuntimeError("Agent mismatch")
    action = data["action"]
    if action == "login":
        return codex_login()
    if action == "provider":
        return codex_status()
    from hermes_cli.gateway_client import connect_gateway
    async with connect_gateway(sessions_only=True) as client:
        desc = await client.rpc("runtime.describe")
        if action == "health":
            from hermes_cli.version_info import get_version_info
            send("done", version=str(get_version_info().display_version))
            return
        if action == "create":
            snapshot = await client.rpc("session.create", source="gui", request_id=data["id"],
                **{k:data[k] for k in ("provider","model","reasoning") if data.get(k)},
                toolsets=["stackato","skills"], skills=[os.environ["HERMES_PROFILE"]],
                client={"name":"stackato","kind":"webapp"})
            send("done", session=snapshot["session_id"])
            return
        sid=data["session"]
        snapshot=await client.rpc("session.resume",session_id=sid)
        if action=="history":
            send("done", messages=transcript(snapshot), busy=bool(snapshot.get("pending")))
            return
        if action == "stop":
            # Cancel only this admission, including a queued turn that has
            # started since the user clicked Stop. Never interrupt by session alone.
            params = dict(session_id=sid, admission_id=data["admission"])
            receipt = await client.rpc("prompt.receipt", **params)
            if receipt["status"] != "terminal":
                receipt = await client.rpc("prompt.cancel", **params)
            for _ in range(40):
                if receipt["status"] == "terminal":
                    return send("done", stopped=True)
                await asyncio.sleep(0.25)
                receipt = await client.rpc("prompt.receipt", **params)
            return send("error", message="Hermes has not confirmed the stop yet. Retry Stop.")
        if action != "submit":
            raise ValueError("Unknown action")
        opts = {}
        if data.get("model"):
            route = {k: data[k] for k in ("model", "provider", "reasoning")}
            # A frozen GUI session predating the local provider cannot resolve
            # it through a one-turn override. An explicit model pick consults
            # the current profile and keeps the existing session and history.
            if data["provider"].startswith("custom:stackato-native-") or data.get("switchBack"):
                selected = await client.rpc("session.mutate", session_id=sid, operation="model",
                    request_id="engine-" + data["input"], payload=route,
                    expected_revision=snapshot["revision"],
                    expected_generation=snapshot["execution_generation"])
                if selected.get("status") == "confirmation_required":
                    return send("error", message="Hermes requires confirmation for this model switch. No message was sent.")
                if (selected.get("model") != route["model"] or
                        selected.get("provider") not in (None, route["provider"])):
                    return send("error", message="Hermes did not confirm the selected model and engine. No message was sent.")
            else:
                opts["model_override"] = route
        receipt=await client.rpc("prompt.submit",session_id=sid,input_id=data["input"],text=data["text"],**opts)
        aid=receipt["admission_id"]
        send("accepted", admission=aid)
        while True:
            if receipt.get("status") == "terminal":
                result=await client.rpc("prompt.receipt",session_id=sid,admission_id=aid,include_result=True)
                send("done", text=(result.get("result") or {}).get("final_response",""), outcome=result.get("outcome"))
                return
            try:
                event=await asyncio.wait_for(client.events.get(),timeout=10)
            except asyncio.TimeoutError:
                receipt=await client.rpc("prompt.receipt",session_id=sid,admission_id=aid)
                continue
            if isinstance(event, Exception):
                raise event
            e=event.get("params",{})
            if e.get("session_id")!=sid:
                continue
            p=e.get("payload") or {}
            kind=e.get("type")
            if kind=="session.replay_gap":
                await client.rpc("session.resume",session_id=sid)
                continue
            if (e.get("admission_id") or p.get("admission_id"))!=aid:
                continue
            if kind=="message.delta":
                send("delta",text=p.get("text") or p.get("delta") or p.get("content") or "")
            if kind=="message.complete":
                send("done",text=p.get("text") or p.get("content") or "",outcome=p.get("outcome"))
                return
            if kind=="tool.start":
                send("activity",tool=p.get("tool_name") or p.get("name") or "Orchestrator",
                     operation=(p.get("args") or {}).get("operation") if isinstance(p.get("args"),dict) else None)

if __name__ == "__main__":
    try:
        asyncio.run(run(json.load(sys.stdin)))
    except Exception as exc:
        send("error",message="Hermes request failed ("+type(exc).__name__+"). Check gateway and agent sign-in.")
