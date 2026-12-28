"""Bitbucket review reads and a single confirmed comment operation via the installed Hermes MCP runtime."""
import asyncio
import hashlib
import json
import os
import re
import sys
from urllib.parse import urlsplit

ENDPOINT = "https://mcp.atlassian.com/v2/mcp"
NAME = "stackato-atlassian-v2"
PR = "getBitbucketRepoPullRequest"
DIFF = PR + "Diff"
COMMENT = "addBitbucketRepoPullRequestComment"
COMMENTS = "listBitbucketRepoPullRequestComments"
PULL_REQUESTS = "listBitbucketRepoPullRequests"
PR_FIELDS = ["id", "state", "title", "summary.raw", "links.html.href",
             "source.branch.name", "destination.branch.name",
             "source.commit.hash", "destination.commit.hash",
             "source.repository.full_name", "destination.repository.full_name"]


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


async def discussion(session, tools, target):
    # Only follow numbered pages of the original PR. Never dereference a returned URL.
    direct = COMMENTS in tools
    if not direct:
        if not {"discover", "executeRead"} <= tools:
            raise Unavailable("Comment listing unavailable.")
        found = await call(session, "discover", {"query": "list Bitbucket pull request comments"})
        if not any(op["name"] == COMMENTS and op["executeTool"] == "executeRead" for op in found["results"]):
            raise Unavailable("Comment listing unavailable.")
    fields = ["values.id", "values.parent.id", "values.user.display_name", "values.content.raw",
              "values.created_on", "values.updated_on", "values.resolution", "values.deleted",
              "values.inline.path", "values.inline.to", "values.inline.from", "values.inline.outdated",
              "values.pullrequest.id", "page", "pagelen", "size", "next"]
    comments = []
    seen = set()
    total = None
    budget = 512 * 1024
    for page in range(1, 101):
        inputs = {**target, "page": page, "pagelen": 25}
        result = (await call(session, COMMENTS, inputs) if direct else
                  await call(session, "executeRead", {"name": COMMENTS, "inputs": inputs, "responseFields": fields}))
        values = result.get("values")
        if (not isinstance(values, list) or result.get("page") != page
                or type(result.get("size")) is not int or result["size"] < 0
                or (total is not None and total != result["size"])):
            raise Unavailable("Incomplete comment pagination.")
        total = result["size"]
        for row in values:
            cid = row["id"]
            parent = (row.get("parent") or {}).get("id")
            if (type(cid) is not int or cid <= 0 or cid in seen
                    or (parent is not None and (type(parent) is not int or parent <= 0))
                    or (row.get("pullrequest") or {}).get("id", target["prId"]) != target["prId"]):
                raise Unavailable("Unexpected comment identity.")
            seen.add(cid)
            deleted = row.get("deleted") is True
            raw = "" if deleted else (row.get("content") or {}).get("raw")
            if not isinstance(raw, str):
                raise Unavailable("Comment text missing.")
            inline = row.get("inline") or {}
            item = {"id": cid, "parent": parent, "deleted": deleted, "resolved": row.get("resolution") is not None,
                    "author": "" if deleted else (row.get("user") or {}).get("display_name", ""),
                    "created": row.get("created_on"), "updated": row.get("updated_on"),
                    "inline": {k: inline[k] for k in ("path", "to", "from", "outdated") if k in inline},
                    "text": raw}
            budget -= len(json.dumps(item))
            if budget < 0:
                raise Unavailable("Comment context too large.")
            comments.append(item)
        if len(comments) == total and not result.get("next"):
            return {"comments": comments}
        if not values or len(comments) >= total:
            break
    raise Unavailable("Incomplete comment list.")


async def run(session, target, comment=None, listing=None, verify=None, metadata_only=False, comments_only=False):
    await session.initialize()
    tools = {tool.name for tool in (await session.list_tools()).tools}
    if comments_only:
        return await discussion(session, tools, target)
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
        args = {"name": op, "inputs": target}
        if op == PR:
            args["responseFields"] = PR_FIELDS
        return await call(session, "executeRead", args)

    pr = await read(PR)
    src, dst = pr["source"], pr["destination"]
    metadata = {"title": pr.get("title", "")[:300], "description": (pr.get("summary") or {}).get("raw", "")[:6000],
                "url": pr["links"]["html"]["href"].rstrip("/"), "id": pr["id"], "state": pr["state"],
                "source": src["branch"]["name"], "destination": dst["branch"]["name"],
                "sourceRepo": (src.get("repository") or {}).get("full_name"),
                "destinationRepo": (dst.get("repository") or {}).get("full_name"),
                "head": (src.get("commit") or {}).get("hash"), "base": (dst.get("commit") or {}).get("hash")}
    if metadata_only:
        return metadata
    revisions = comment.get("revisions") if comment is not None else None
    if revisions is None:
        diff = await read(DIFF)
        patch = diff["diff"] if isinstance(diff, dict) else diff
    if comment is not None:
        anchor = comment.get("anchor") or {}
        path, line = anchor.get("path"), anchor.get("line")
        parent = anchor.get("parentCommentId")
        if parent is not None:
            if type(parent) is not int or parent < 1 or set(anchor) != {"parentCommentId"}:
                return {"rejected": True}
        elif (not isinstance(path, str) or not path.strip() or any(p in ("", ".", "..") for p in path.split("/"))
                or ("line" in anchor and (type(line) is not int or line < 1))):
            return {"rejected": True}
        url = "https://bitbucket.org/{workspaceId}/{repoId}/pull-requests/{prId}".format(**target)
        if metadata["state"] != "OPEN" or metadata["url"] != url or metadata["id"] != target["prId"]:
            return {"rejected": True}
        if revisions is not None:
            repo = "{workspaceId}/{repoId}".format(**target)
            if (metadata["sourceRepo"] != repo or metadata["destinationRepo"] != repo
                    or any(metadata[k] != revisions[k] for k in ("source", "destination"))
                    or any(not re.fullmatch(r"[0-9a-f]{12,40}", metadata[k] or "")
                           or not revisions[k].startswith(metadata[k]) for k in ("head", "base"))):
                return {"rejected": True}
        elif hashlib.sha256(patch.encode()).hexdigest() != comment["sha256"]:
            return {"rejected": True}
        if not await can_comment(session, tools):
            return {"rejected": True}
        args = {**target, "content": comment["body"]}
        if parent is not None:
            args["parentCommentId"] = parent
        else:
            args["inlinePath"] = path
        if line is not None:
            args["inlineToLine"] = line
        try:
            if COMMENT in tools:
                posted = await call(session, COMMENT, args)
            else:
                posted = await call(session, "executeWrite", {"name": COMMENT, "inputs": args,
                                    "responseFields": ["id", "parent.id"] if parent else ["id", "inline.path", "inline.to"]})
        except Unavailable:
            # MCP explicitly rejected the call. A lost response is handled separately.
            return {"rejected": True}
        if parent:
            return {"commentId": posted["id"], "locationUnverified": (posted.get("parent") or {}).get("id") != parent}
        inline = posted.get("inline") or {}
        return {"commentId": posted["id"], "locationUnverified":
                inline.get("path") != path or inline.get("to") != line}
    return {**metadata, "diff": patch}


async def authorize_in_tab(url):
    # The initiating browser tab handles navigation. Hermes keeps the OAuth
    # callback listener, state validation, PKCE and token storage.
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in {"auth.atlassian.com", "mcp.atlassian.com"}:
        raise Unavailable("Unexpected Atlassian authorization address.")
    print(json.dumps({"authorize": url}), flush=True)


def transport_options(action):
    # A 4 MiB patch can appear as both text and structured content, with JSON
    # escaping. Keep a finite transport cap on both review and pre-post reads.
    return {"max_sse_event_size": 16 * 1024 * 1024} if action in ("review", "comment", "discussion") else {}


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
                streamable_http_client(ENDPOINT, http_client=client, **transport_options(action)) as streams, \
                ClientSession(*streams[:2]) as session:
            if action == "discussion":
                return await run(session, json.loads(sys.argv[2]), comments_only=True)
            if action == "list":
                return await run(session, None, listing=json.loads(sys.argv[2]))
            if login and len(sys.argv) > 2:
                return await run(session, None, verify=json.loads(sys.argv[2]))
            if action == "comment":
                data = json.load(sys.stdin)
                return await run(session, data["target"], data)
            if action in ("review", "metadata"):
                return await run(session, json.loads(sys.argv[2]), metadata_only=action == "metadata")
            return await run(session, None)


def error(exc):
    if isinstance(exc, BaseExceptionGroup):
        return error(exc.exceptions[0])
    if isinstance(exc, Unavailable):
        return str(exc)
    if re.search(r"Server-sent event exceeded the \d+ byte limit", str(exc)):
        return "Atlassian MCP response exceeded the event size limit."
    if str(exc).startswith("OAuth callback timed out"):
        return "Sign-in expired before Atlassian returned to Stackato. Start sign-in again and complete consent within five minutes."
    if str(exc).startswith("OAuth authorization failed:"):
        return "Atlassian did not authorize this sign-in. Your previous connection is unchanged."
    if isinstance(exc, (KeyError, TypeError, ValueError)):
        return "Unexpected MCP response. Verify access in Settings."
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status == 401:
        return "Atlassian rejected the session. Reconnect in Settings."
    if status == 403:
        return "Atlassian denied access. Check account and repository permissions."
    if status == 429:
        return "Atlassian rate limit reached. Wait before retrying."
    if isinstance(status, int) and 500 <= status < 600:
        return f"Atlassian service unavailable (HTTP {status})."
    if isinstance(exc, TimeoutError):
        return "Atlassian request timed out."
    return "Atlassian connection failed. Check the connection in Settings if the problem persists."


if __name__ == "__main__":
    try:
        print(json.dumps(asyncio.run(main(sys.argv[1]))))
    except Exception as exc:
        print(json.dumps({"error": error(exc)}))
