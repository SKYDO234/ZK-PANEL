import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import type { Server } from '../shared/types.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zk-ubuntu-create-'));
process.env.DATA_DIR = root;
process.env.DOCKER_SOCKET = path.join(root, 'docker.sock');
process.env.ZK_MODE = 'demo';
delete process.env.IMAGE_ALLOWLIST;
const { config } = await import('../server/config.js');
const { catalog } = await import('../server/catalog.js');
const docker = await import('../server/docker-runtime.js');

const ubuntu = catalog.find(template => template.id === 'ubuntu')!;
test('Ubuntu image is allowed by default in runtime, Compose configurations and example', async () => {
  assert.equal(ubuntu.image, 'ubuntu:24.04');
  assert.deepEqual(ubuntu.command, ['bash']);
  assert.ok(config.imageAllowlist.includes(ubuntu.image));
  for (const file of ['compose.yaml', 'compose.agent.yaml', '.env.example']) {
    const text = await fs.readFile(file, 'utf8');
    const allowlist = text.split('\n').find(line => line.trim().startsWith('IMAGE_ALLOWLIST=')) ?? text.split('\n').find(line => line.trim().startsWith('IMAGE_ALLOWLIST:'));
    assert.ok(allowlist?.includes('ubuntu:24.04'), file);
  }
});
test('an explicit administrator image allowlist is never broadened', () => {
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', 'const {config}=await import("./server/config.ts");console.log(JSON.stringify(config.imageAllowlist))'], {
    env: { ...process.env, DATA_DIR: root, ZK_MODE: 'demo', IMAGE_ALLOWLIST: 'alpine:3.22' }, encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), ['alpine:3.22']);
});
test('Ubuntu provision sends approved image and an unprivileged interactive shell to Docker', async () => {
  let created: any;
  const requests: string[] = [];
  const daemon = http.createServer(async (req, res) => {
    const url = req.url || '';
    requests.push(`${req.method} ${url}`);
    if (req.method === 'GET' && url.endsWith('/json')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: 'no such container' })); }
    else if (req.method === 'POST' && url.startsWith('/images/create?')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"status":"Downloaded"}\n'); }
    else if (req.method === 'POST' && url.startsWith('/containers/create?')) {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      created = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ Id: 'ubuntu-test-container', Warnings: [] }));
    } else if (req.method === 'POST' && url.endsWith('/start')) { res.writeHead(204); res.end(); }
    else { res.writeHead(500); res.end(`Unexpected ${req.method} ${url}`); }
  });
  await new Promise<void>(resolve => daemon.listen(process.env.DOCKER_SOCKET!, resolve));
  try {
    const server = { id: 'zk-ubuntu', ownerId: 'owner', kind: 'container', templateId: 'ubuntu', environment: {}, memory: 2048, cpu: 100, disk: 10240, port: 25565 } as Server;
    assert.equal(await docker.provision(server, ubuntu), 'ubuntu-test-container');
    assert.equal(created.Image, 'ubuntu:24.04');
    assert.deepEqual(created.Cmd, ['bash']);
    assert.equal(created.User, '1000:1000');
    assert.equal(created.OpenStdin, true);
    assert.equal(created.StdinOnce, false);
    assert.equal(created.Tty, true);
    assert.ok(requests.some(item => item.includes('/images/create?') && item.includes('ubuntu')));
  } finally { await new Promise<void>(resolve => daemon.close(() => resolve())); }
});
test('an administrator-disabled Ubuntu template stays disabled across upgrades', () => {
  const code = `const {templates,seed,db}=await import("./server/db.ts"); const u=templates.get("ubuntu"); const before=u.enabled; u.enabled=false; templates.save(u); seed(); console.log(JSON.stringify([before,templates.get("ubuntu").enabled])); db.close()`;
  const run = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    env: { ...process.env, DATA_DIR: root, ZK_MODE: 'docker', SESSION_SECRET: 'test-secret-at-least-thirty-two-characters-long' }, encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), [true, false]);
});

test('remote node accepts and provisions the default Ubuntu template', async () => {
  const port = 32000 + Math.floor(Math.random() * 8000);
  const token = 'node-token-for-ubuntu-test-over-32-characters';
  let created: any;
  const daemon = http.createServer(async (req, res) => {
    const url = req.url || '';
    if (req.method === 'GET' && url.endsWith('/json')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"message":"not found"}'); }
    else if (req.method === 'POST' && url.startsWith('/images/create?')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"status":"Downloaded"}\n'); }
    else if (req.method === 'POST' && url.startsWith('/containers/create?')) {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      created = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(201, { 'Content-Type': 'application/json' }); res.end('{"Id":"remote-ubuntu","Warnings":[]}');
    } else if (req.method === 'POST' && url.endsWith('/start')) { res.writeHead(204); res.end(); }
    else { res.writeHead(500); res.end(); }
  });
  await new Promise<void>(resolve => daemon.listen(process.env.DOCKER_SOCKET!, resolve));
  const agent = spawn(process.execPath, ['--import', 'tsx', 'agent/index.ts'], { env: {
    ...process.env, DATA_DIR: root, ZK_MODE: 'docker', NODE_TOKEN: token,
    SESSION_SECRET: 'test-secret-at-least-thirty-two-characters-long', AGENT_PORT: String(port),
    WORKSPACE_HOST_PATH: path.join(root, 'workspaces'), WORKSPACE_PATH: path.join(root, 'workspaces'),
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).status === 401) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'agent did not start');
    const server = { id: 'zk-remoteubuntu', name: 'Ubuntu node', kind: 'container', templateId: 'ubuntu', environment: {}, memory: 2048, cpu: 100, disk: 10240, port: 25565 };
    const result = await fetch(`http://127.0.0.1:${port}/servers/${server.id}/provision`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ server, template: ubuntu }) });
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal((await result.json()).containerId, 'remote-ubuntu');
    assert.equal(created.Image, 'ubuntu:24.04');
    assert.deepEqual(created.Cmd, ['bash']);
  } finally {
    agent.kill('SIGTERM');
    if (agent.exitCode === null) await Promise.race([once(agent, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
    if (agent.exitCode === null) agent.kill('SIGKILL');
    await new Promise<void>(resolve => daemon.close(() => resolve()));
  }
});
test.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
