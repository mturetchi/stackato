"""Exercise the fixed MCP operation without a network or credentials."""
import asyncio
from contextlib import redirect_stdout
from io import StringIO
import json
import hashlib
import runpy
from pathlib import Path
from types import SimpleNamespace

adapter = runpy.run_path(str(Path(__file__).resolve().parents[1]/'packages/hermes-client/atlassian.py'))
for operation in ("review", "comment"):
    assert adapter["transport_options"](operation) == {"max_sse_event_size": 16 * 1024 * 1024}
for operation in ("metadata", "login", "list", "check"):
    assert adapter["transport_options"](operation) == {}
overflow = Exception("SSE stream failed: Server-sent event exceeded the 1048576 byte limit.")
assert "event size limit" in adapter["error"](ExceptionGroup("MCP", [overflow]))
assert "Reconnect" not in adapter["error"](Exception("unknown"))
assert "timed out" in adapter["error"](TimeoutError())
for status, expected in [(401, "Reconnect"), (403, "denied"), (429, "rate limit"), (503, "unavailable")]:
    failure = Exception("private details")
    failure.response = SimpleNamespace(status_code=status)
    assert expected in adapter["error"](ExceptionGroup("MCP", [failure]))

target = dict(workspaceId="team", repoId="example", prId=5)
comment = dict(body="Example", anchor={"path":"file.txt","line":5},
               sha256=hashlib.sha256(b"fixture").hexdigest())


class Session:
    def __init__(self):
        self.writes=[]

    async def initialize(self):
        pass

    async def list_tools(self):
        return SimpleNamespace(tools=[SimpleNamespace(name=n) for n in ["discover","executeRead","executeWrite"]])

    async def call_tool(self, name, args):
        if name=="discover":
            value={"results":[{"name":adapter[k],"executeTool":"executeRead" if k!="COMMENT" else "executeWrite"}
                              for k in ("PR","DIFF","COMMENT","PULL_REQUESTS")]}
        elif name=="executeRead" and args["name"]==adapter["PULL_REQUESTS"]:
            assert args["inputs"]==dict(workspaceId="team",repoId="example",state="OPEN",page=2,pagelen=25)
            assert "values.created_on" in args["responseFields"]
            value={"values":[{"id":5}]}
        elif name=="executeRead":
            assert args["inputs"]==target
            if args["name"]==adapter["PR"]:
                value={"id":5,"state":"OPEN","source":{"branch":{"name":"feature"}},"destination":{"branch":{"name":"main"}},
                       "links":{"html":{"href":"https://bitbucket.org/team/example/pull-requests/5"}}}
            else:
                assert args["name"]==adapter["DIFF"]
                value={"diff":"fixture"}
        else:
            assert name=="executeWrite" and args["name"]=="addBitbucketRepoPullRequestComment"
            self.writes.append(args["inputs"])
            assert args["responseFields"] == ["id", "inline.path", "inline.to"]
            value={"id":44, "inline":{"path":args["inputs"]["inlinePath"],"to":args["inputs"].get("inlineToLine")}}
        return SimpleNamespace(structured_content={"data":value})


async def test():
    url="https://auth.atlassian.com/authorize?fixture=1"
    with redirect_stdout(StringIO()) as output:
        await adapter["authorize_in_tab"](url)
    assert json.loads(output.getvalue())=={"authorize":url}
    for bad in ("https://auth.atlassian.com.example.invalid/", "http://auth.atlassian.com/", "javascript:alert(1)"):
        try:
            await adapter["authorize_in_tab"](bad)
            raise AssertionError("Untrusted sign-in target accepted")
        except adapter["Unavailable"]:
            pass
    assert "Sign-in expired" in adapter["error"](RuntimeError("OAuth callback timed out — fixture"))
    assert "private details" not in adapter["error"](RuntimeError("OAuth authorization failed: private details"))
    run=adapter["run"]
    session=Session()
    listing=dict(workspaceId="team",repoId="example",page=2)
    assert (await run(session,None,listing=listing))["values"]==[{"id":5}]
    assert (await run(session,None,verify=listing))["state"]=="connected"
    class Denied(Session):
        async def call_tool(self, name, args):
            if args.get("name")==adapter["PULL_REQUESTS"]:
                return SimpleNamespace(is_error=True,content=[SimpleNamespace(type="text",text='{"statusCode":404,"message":"private details"}')])
            return await super().call_tool(name,args)
    try:
        await run(Denied(),None,verify=listing)
        raise AssertionError("Missing access must block the account switch")
    except adapter["Unavailable"] as error:
        assert "Signed in" in str(error) and "404" in str(error) and "team/example" in str(error)
        assert "private details" not in str(error)
    assert not session.writes
    assert (await run(session,None))["comments"]
    assert (await run(session,target))["id"]==5
    assert (await run(session,target,{**comment,"sha256":"moved"}))["rejected"]
    assert not session.writes
    assert await run(session,target,comment)=={"commentId":44, "locationUnverified":False}
    assert session.writes==[{**target,"content":"Example","inlinePath":"file.txt","inlineToLine":5}]
    for missing in (None, {}, {"path":"../file.txt"}, {"path":"file.txt","line":0}):
        assert (await run(session,target,{**comment,"anchor":missing}))["rejected"]
    assert len(session.writes)==1
    result = await run(session,target,{**comment,"anchor":{"path":"file.txt"}})
    assert not result["locationUnverified"]
    assert session.writes[-1]=={**target,"content":"Example","inlinePath":"file.txt"}

    class MissingLocation(Session):
        async def call_tool(self, name, args):
            if name == "executeWrite":
                return SimpleNamespace(structured_content={"data":{"id":45}})
            return await super().call_tool(name,args)

    assert await run(MissingLocation(),target,comment)=={"commentId":45,"locationUnverified":True}

    class Large(Session):
        async def call_tool(self, name, args):
            if name == "executeRead":
                assert args["name"] == adapter["PR"]
                assert "source.commit.hash" in args["responseFields"]
                assert "destination.repository.full_name" in args["responseFields"]
                result = await super().call_tool(name, args)
                for side, digit in (("source", "a"), ("destination", "b")):
                    result.structured_content["data"][side].update(
                        commit={"hash": digit*12}, repository={"full_name": "team/example"})
                return result
            return await super().call_tool(name, args)

    large = Large()
    metadata = await run(large, target, metadata_only=True)
    assert "diff" not in metadata and metadata["head"] == "a"*12 and metadata["base"] == "b"*12
    revisions = dict(head="a"*40, base="b"*40, source="feature", destination="main")
    for mismatch in ({"head": "c"*40}, {"base": "d"*40}, {"source":"other"}):
        assert (await run(large, target, {**comment, "revisions": {**revisions, **mismatch}}))["rejected"]
    assert not large.writes
    assert (await run(large, target, {**comment, "revisions": revisions}))["commentId"] == 44
    assert len(large.writes) == 1


asyncio.run(test())
