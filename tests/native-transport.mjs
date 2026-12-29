// Optional offline check against the installed Hermes runtime, with a synthetic Codex response.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import fastify from 'fastify'
import { NativeRuntime, installProviders, registerNative } from '../apps/server/native.ts'
export async function checkTransport({ python, args, options }) {
  const dir = mkdtempSync(join(tmpdir(), 'stackato-provider-'))
  const runtime = new NativeRuntime(dir)
  const api = fastify()
  try {
    registerNative(api, runtime, 0)
    await api.listen({ host: '127.0.0.1', port: 0 })
    const file = join(dir, 'config.yaml')
    writeFileSync(file, JSON.stringify({ model: { provider: 'openai-codex', default: 'gpt-6.2-sol' } }))
    installProviders(runtime.key(true), api.server.address().port, [file])
    const boot = args.at(-2).split('runpy.run_path(')[0]
    const proc = spawn(
      python,
      [
        ...args.slice(0, -2),
        boot +
          `
import socket, json
connect=socket.socket.connect
def offline(sock,addr):
    if not isinstance(addr,tuple) or addr[0]!='127.0.0.1': raise OSError("Fixture is offline")
    return connect(sock,addr)
socket.socket.connect=offline
os.environ.update(HERMES_HOME=os.getcwd(),HOME=os.getcwd())
from gateway.session_cli_turn import one_turn_runtime
from gateway.session_kanban import kanban_launch_policy
from types import SimpleNamespace
from hermes_cli.runtime_provider import resolve_runtime_provider
from run_agent import AIAgent
config=json.load(open("config.yaml"))
provider='custom:stackato-native-medium'
override=dict(provider=provider,model='gpt-6.2-sol',reasoning='medium')
model,route=one_turn_runtime(override,'gpt-6.2-sol',dict(provider='openai-codex',api_mode='codex_responses'),config)
card=SimpleNamespace(provider_override=provider,model_override=model,reasoning_effort='medium')
policy=kanban_launch_policy(card,os.getcwd(),config)
assert policy.model==model and json.loads(policy.request_json)['provider']==provider
for runtime in [route,resolve_runtime_provider(requested=provider)]:
    assert runtime['base_url']==config['providers'][provider.split(':')[1]]['base_url']
    assert runtime['api_key']==open('native.key').read()
    agent=AIAgent(model=model,provider=runtime['provider'],api_mode=runtime['api_mode'],api_key=runtime['api_key'],base_url=runtime['base_url'],
        enabled_toolsets=['skills'],max_iterations=3,quiet_mode=True,skip_memory=True,skip_context_files=True,
        skip_background_review=True,save_trajectories=False,load_soul_identity=False,fallback_model=None,cwd=os.getcwd())
    assert 'skills_list' in agent.valid_tool_names
    result=agent.run_conversation("Synthetic connection")
    assert result.get('final_response')=='STACKATO_OK',str(result.get('error'))[:120]
`,
      ],
      { cwd: dir, stdio: 'inherit', timeout: 60000, env: options.env },
    )
    assert.equal(await new Promise((resolve) => proc.on('close', resolve)), 0)
  } finally {
    await api.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
