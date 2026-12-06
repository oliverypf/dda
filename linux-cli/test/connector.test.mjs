import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { connectorKeyNames, main } from '../src/main.mjs';
import { describeApproval } from '../src/approval.mjs';
import { formatHumanCommandResult } from '../src/render.mjs';

const makeCapture = () => {
  let out = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString('utf8');
      cb();
    }
  });
  return { stream, text: () => out };
};

describe('linux-cli connector command & approval display', () => {
  it('manages connectors end-to-end via CLI (templates, add, list, disable, delete)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dda-cli-conn-'));
    try {
      const env = {
        ...process.env,
        DDA_PLATFORM: 'linux-cli',
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_DATA_HOME: join(dir, 'data'),
        XDG_STATE_HOME: join(dir, 'state'),
        XDG_CACHE_HOME: join(dir, 'cache')
      };
      const run = async (argv) => {
        const stdout = makeCapture();
        const stderr = makeCapture();
        const code = await main(argv, { stdout: stdout.stream, stderr: stderr.stream, env, isTTY: false, disableSignals: true });
        return { code, stdout: stdout.text(), stderr: stderr.text() };
      };

      const templatesRes = await run(['connector', 'templates', '--format', 'jsonl']);
      assert.equal(templatesRes.code, 0, templatesRes.stderr);
      const templatesJson = JSON.parse(templatesRes.stdout.trim());
      assert.equal(templatesJson.ok, true);
      assert.ok(templatesJson.templates.some((item) => item.templateId === 'github'));

      const addRes = await run([
        'connector', 'add',
        '--template', 'github',
        '--connector-id', 'team-gh',
        '--default-owner', 'acme',
        '--default-repo', 'web',
        '--format', 'jsonl'
      ]);
      assert.equal(addRes.code, 0, addRes.stderr);
      const added = JSON.parse(addRes.stdout.trim());
      assert.equal(added.ok, true);
      assert.equal(added.connector.id, 'team-gh');

      const listHuman = await run(['connector', 'list', '--format', 'human']);
      assert.equal(listHuman.code, 0, listHuman.stderr);
      assert.match(listHuman.stdout, /team-gh/u);
      assert.match(listHuman.stdout, /github:enabled/u);

      const disableRes = await run(['connector', 'disable', '--connector-id', 'team-gh', '--format', 'jsonl']);
      assert.equal(disableRes.code, 0, disableRes.stderr);
      assert.equal(JSON.parse(disableRes.stdout.trim()).connector.enabled, false);

      const deleteRes = await run(['connector', 'delete', '--connector-id', 'team-gh', '--format', 'jsonl']);
      assert.equal(deleteRes.code, 0, deleteRes.stderr);
      assert.equal(JSON.parse(deleteRes.stdout.trim()).deleted, true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('extracts only enabled connector env secret names for runtime forwarding', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dda-cli-conn-env-'));
    try {
      const file = join(dir, 'connectors.json');
      await writeFile(file, JSON.stringify({
        schemaVersion: '1.0',
        connectors: [
          { id: 'gh', enabled: true, auth: { type: 'bearer', secretRef: 'env:GITHUB_TOKEN' } },
          { id: 'off', enabled: false, auth: { type: 'bearer', secretRef: 'env:DISABLED_TOKEN' } },
          { id: 'mcp', enabled: true, secretEnv: { K: 'env:MCP_SECRET_VAR', S: 'store:mcp' } }
        ]
      }), 'utf8');
      const names = await connectorKeyNames(file);
      assert.deepEqual(names, ['GITHUB_TOKEN', 'MCP_SECRET_VAR']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('formats connector approvals and test results clearly for humans', () => {
    const text = describeApproval({
      payload: {
        requestId: 'req-1',
        requestDigest: 'sha256:abc',
        connectorId: 'gh',
        connectorTool: 'create_issue',
        method: 'POST',
        host: 'api.github.com',
        path: '/repos/acme/web/issues',
        codePreview: '连接器：gh (github)\n工具：create_issue'
      }
    });
    assert.match(text, /连接器 gh \/ create_issue/u);
    assert.match(text, /POST api\.github\.com\/repos\/acme\/web\/issues/u);

    const renderedTest = formatHumanCommandResult('connector', 'test', {
      ok: true,
      test: {
        ok: true,
        connectorId: 'gh',
        latencyMs: 120,
        summary: '已连接 GitHub',
        tools: [{ name: 'get_repo', readOnly: true }]
      }
    });
    assert.match(renderedTest, /连接测试\s+gh\s+\[OK\]\s+120ms/u);
  });
});
