"""Bitbucket review reads and a single confirmed comment operation via the installed Hermes MCP runtime."""
import asyncio
import hashlib
import json
import os
import sys
from urllib.parse import urlsplit

ENDPOINT = "https://mcp.atlassian.com/v2/mcp"
NAME = "stackato-atlassian-v2"
PR = "getBitbucketRepoPullRequest"
DIFF = PR + "Diff"
COMMENT = "addBitbucketRepoPullRequestComment"
PULL_REQUESTS = "listBitbucketRepoPullRequests"


class Unavailable(Exception):
    pass


async def call(session, name, args):
    result = await session.call_tool(name, args)
    body = getattr(result, "structured_content", None)
    if body is None:
        raw = "\n".join(x.text for x in getattr(result, "content", []) if x.type == "text")
        try:
            body = json.JSONDecoder().raw_decode(raw.strip())[0]
        except ValueError:
            body = raw
    if getattr(result, "is_error", False) or (isinstance(body, dict) and body.get("error")):
        if name == PULL_REQUESTS or args.get("name") == PULL_REQUESTS:
            query = args.get("inputs", args)
            repo = f'{query["workspaceId"]}/{query["repoId"]}'
            code = body.get("statusCode") if isinstance(body, dict) else None
            if code in (403, 404):
                raise Unavailable(f"Bitbucket returned {code} for {repo}. This account cannot see the repository through MCP.")
            if code == 429:
                raise Unavailable("Bitbucket rate limit reached. Wait and refresh the list.")
            raise Unavailable(f"Could not list pull requests for {repo}. Check your Atlassian connection.")
        raise Unavailable(f"{name} failed. Check Bitbucket access for this account and repository.")
    return body.get("data", body) if isinstance(body, dict) else body


async def can_comment(session, tools):
    if COMMENT in tools:
        return True
    if not {"discover", "executeWrite"} <= tools:
        return False
    found = await call(session, "discover", {"query": "add a comment to a Bitbucket pull request"})
    return any(op["name"] == COMMENT and op["executeTool"] == "executeWrite" for op in found["results"])


async def open_pull_requests(session, tools, query):
    inputs = {"workspaceId": query["workspaceId"], "repoId": query["repoId"],
              "state": "OPEN", "page": query["page"], "pagelen": 25}
    if PULL_REQUESTS in tools:
        return await call(session, PULL_REQUESTS, inputs)
    if {"discover", "executeRead"} <= tools:
        found = await call(session, "discover", {"query": "list pull requests in a Bitbucket repository"})
        if any(op["name"] == PULL_REQUESTS and op["executeTool"] == "executeRead" for op in found["results"]):
            fields = ["values.id", "values.title", "values.state", "values.author.display_name",
                      "values.source.branch.name", "values.destination.branch.name",
                      "values.created_on", "values.updated_on", "page", "pagelen", "size"]
            return await call(session, "executeRead", {"name": PULL_REQUESTS, "inputs": inputs,
                                                       "responseFields": fields})
    raise Unavailable("Listing Bitbucket pull requests is unavailable. Paste a PR link in the request.")


async def run(session, target, comment=None, listing=None, verify=None):
    await session.initialize()
    tools = {tool.name for tool in (await session.list_tools()).tools}
    if listing is not None:
        return await open_pull_requests(session, tools, listing)
    # Bitbucket reads are scoped by workspace and repository. A valid Bitbucket
    # grant may return an empty Jira/Confluence site list.
    direct = {PR, DIFF} <= tools
    if not direct:
        if not {"discover", "executeRead"} <= tools:
            raise Unavailable("This MCP connection does not expose Bitbucket reads.")
        found = await call(session, "discover", {"query": "get a Bitbucket pull request by ID"})
        reads = {op["name"] for op in found["results"] if op["executeTool"] == "executeRead"}
        if not {PR, DIFF} <= reads:
            raise Unavailable("Bitbucket pull request reads are unavailable. Check site access.")
    if not target:
        if verify is not None:
            try:
                page = await open_pull_requests(session, tools, verify)
            except Unavailable as exc:
                raise Unavailable(f"Signed in. {exc} Your previous connection is unchanged.") from exc
            if not isinstance(page, dict) or not isinstance(page.get("values"), list):
                raise Unavailable("Could not verify repository access. Your previous connection is unchanged.")
        return {"state": "connected", "comments": await can_comment(session, tools)}

    async def read(op):
        if direct:
            return await call(session, op, target)
        return await call(session, "executeRead", {"name": op, "inputs": target})

    pr = await read(PR)
    src, dst = pr["source"], pr["destination"]
    diff = await read(DIFF)
    if comment is not None:
        patch = diff["diff"] if isinstance(diff, dict) else diff
        url = "https://bitbucket.org/{workspaceId}/{repoId}/pull-requests/{prId}".format(**target)
        if (pr["state"] != "OPEN" or pr["links"]["html"]["href"].rstrip("/") != url
                or hashlib.sha256(patch.encode()).hexdigest() != comment["sha256"]
                or not await can_comment(session, tools)):
            return {"rejected": True}
        args = {**target, "content": comment["body"]}
        if comment.get("anchor"):
            args.update(inlinePath=comment["anchor"]["path"], inlineToLine=comment["anchor"]["line"])
        try:
            if COMMENT in tools:
                posted = await call(session, COMMENT, args)
            else:
                posted = await call(session, "executeWrite", {"name": COMMENT, "inputs": args})
        except Unavailable:
            # MCP explicitly rejected the call. A lost response is handled separately.
            return {"rejected": True}
        return {"commentId": posted["id"]}
    return {"title": pr.get("title", "")[:300], "description": pr.get("summary", {}).get("raw", "")[:6000],
            "url": pr["links"]["html"]["href"].rstrip("/"), "id": pr["id"], "state": pr["state"],
            "source": src["branch"]["name"], "destination": dst["branch"]["name"],
            "head": src.get("commit", {}).get("hash"), "base": dst.get("commit", {}).get("hash"),
            "diff": diff["diff"] if isinstance(diff, dict) else diff}


async def authorize_in_tab(url):
    # The initiating browser tab handles navigation. Hermes keeps the OAuth
    # callback listener, state validation, PKCE and token storage.
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in {"auth.atlassian.com", "mcp.atlassian.com"}:
        raise Unavailable("Unexpected Atlassian authorization address.")
    print(json.dumps({"authorize": url}), flush=True)


async def main(action):
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    from tools.mcp.auth.coordinator import MCPOAuthManager
    from tools.mcp.auth.flows import force_interactive_oauth, suppress_interactive_oauth

    login = action == "login"
    with force_interactive_oauth() if login else suppress_interactive_oauth():
        name = os.environ.get("STACKATO_ATLASSIAN_CONNECTION", NAME)
        auth = MCPOAuthManager().get_or_build_provider(name, ENDPOINT, {"client_name": "Stackato (Hermes Agent)"})
        if auth is None:
            raise Unavailable("Hermes OAuth support unavailable.")
        if login:
            auth.context.redirect_handler = authorize_in_tab
        async with httpx2.AsyncClient(auth=auth, timeout=350 if login else 25) as client, \
                streamable_http_client(ENDPOINT, http_client=client) as streams, \
                ClientSession(*streams[:2]) as session:
            if action == "list":
                return await run(session, None, listing=json.loads(sys.argv[2]))
            if login and len(sys.argv) > 2:
                return await run(session, None, verify=json.loads(sys.argv[2]))
            if action == "comment":
                data = json.load(sys.stdin)
                return await run(session, data["target"], data)
            return await run(session, json.loads(sys.argv[2]) if action == "review" else None)


def error(exc):
    if isinstance(exc, BaseExceptionGroup):
        return error(exc.exceptions[0])
    if isinstance(exc, Unavailable):
        return str(exc)
    if str(exc).startswith("OAuth callback timed out"):
        return "Sign-in expired before Atlassian returned to Stackato. Start sign-in again and complete consent within five minutes."
    if str(exc).startswith("OAuth authorization failed:"):
        return "Atlassian did not authorize this sign-in. Your previous connection is unchanged."
    if isinstance(exc, (KeyError, TypeError, ValueError)):
        return "Unexpected MCP response. Verify access in Settings."
    return "Connect Atlassian in Settings, complete browser consent and retry."


if __name__ == "__main__":
    try:
        print(json.dumps(asyncio.run(main(sys.argv[1]))))
    except Exception as exc:
        print(json.dumps({"error": error(exc)}))
