import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { createExplicitLeaseProvider } from '../src/controlled-tools.mjs';
import { ACTIONS, CAPABILITIES, EXECUTION_MODES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import {
  CONNECTOR_TEMPLATES,
  ConnectorStoreError,
  collectConnectorEnvVarNames,
  createConnector,
  deleteConnector,
  getConnector,
  listConnectors,
  loadConnectorSecrets,
  loadConnectorsConfig,
  redactConnectorSecrets,
  setConnectorSecret,
  updateConnector
} from '../src/connector-store.mjs';
import {
  createConnectorHost,
  testConnectorConnection
} from '../src/connector-host.mjs';
import { buildConnectorPromptGuidance } from '../src/connector-tools.mjs';
import { dispatchHostCommand, isInProcessSafeCommand } from '../src/host/command-dispatcher.mjs';
import {
  EXECUTION_PROFILE_LOOKUP,
  EXECUTION_PROFILE_READONLY,
  EXECUTION_PROFILE_RESEARCH,
  executionToolAllowed
} from '../src/decision/bounded-judgments.mjs';
import { redactRuntimeArgv } from '../src/runtime-log-redaction.mjs';

const withTempDir = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-connectors-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe('connector-store: CRUD, validation & secret isolation', () => {
  it('supports create/list/get/update/delete while keeping secrets isolated from connectors.json', async () => {
    await withTempDir(async (dir) => {
      const configPath = join(dir, 'connectors.json');
      const secretsPath = join(dir, 'connector-secrets.json');

      const created = await createConnector({
        id: 'github',
        name: 'Team GitHub',
        type: 'github',
        defaultOwner: 'acme',
        defaultRepo: 'app',
        allowWrite: true
      }, {
        configPath,
        secretsPath,
        secretValue: 'ghp_superSecretTokenValue123456'
      });

      assert.equal(created.overwritten, false);
      assert.equal(created.connector.id, 'github');
      assert.equal(created.connector.auth.secretRef, 'store:github');
      assert.equal(created.connector.secretStatus, 'configured');
      assert.equal(created.connector.hasSecret, true);

      // connectors.json must NEVER contain the plaintext secret
      const rawConfig = await readFile(configPath, 'utf8');
      assert.equal(rawConfig.includes('ghp_superSecretTokenValue123456'), false);

      const storedSecrets = await loadConnectorSecrets(secretsPath);
      assert.equal(storedSecrets.github, 'ghp_superSecretTokenValue123456');

      const listed = await listConnectors({ configPath, secretsPath });
      assert.equal(listed.length, 1);
      assert.equal(listed[0].hasSecret, true);
      assert.equal(JSON.stringify(listed).includes('ghp_superSecretTokenValue123456'), false);

      const updated = await updateConnector('github', { enabled: false }, { configPath, secretsPath });
      assert.equal(updated.connector.enabled, false);

      const loaded = await getConnector('github', { configPath, secretsPath });
      assert.equal(loaded.enabled, false);

      const removed = await deleteConnector('github', { configPath, secretsPath });
      assert.equal(removed.deleted, true);
      const afterSecrets = await loadConnectorSecrets(secretsPath);
      assert.equal(afterSecrets.github, undefined);
    });
  });

  it('rejects private/SSRF hosts, inline secrets, and secret env keys in static config', async () => {
    await withTempDir(async (dir) => {
      const configPath = join(dir, 'connectors.json');
      const secretsPath = join(dir, 'connector-secrets.json');

      await assert.rejects(
        () => createConnector({ id: 'bad1', type: 'http', baseUrl: 'http://127.0.0.1:8080' }, { configPath, secretsPath }),
        (err) => err instanceof ConnectorStoreError && err.code === 'CONNECTOR_URL_FORBIDDEN'
      );

      await assert.rejects(
        () => createConnector({ id: 'bad2', type: 'http', baseUrl: 'http://169.254.169.254/latest' }, { configPath, secretsPath }),
        (err) => err instanceof ConnectorStoreError && err.code === 'CONNECTOR_URL_FORBIDDEN'
      );

      await assert.rejects(
        () => createConnector({
          id: 'bad3',
          type: 'http',
          baseUrl: 'https://api.example.com',
          auth: { type: 'bearer', token: 'inline-secret' }
        }, { configPath, secretsPath }),
        (err) => err instanceof ConnectorStoreError && err.code === 'CONNECTOR_SECRET_INLINE_FORBIDDEN'
      );

      await assert.rejects(
        () => createConnector({
          id: 'bad4',
          type: 'mcp',
          transport: 'stdio',
          command: 'node',
          env: { API_SECRET: 'oops' }
        }, { configPath, secretsPath }),
        (err) => err instanceof ConnectorStoreError && err.code === 'CONNECTOR_CONFIG_INVALID'
      );
    });
  });

  it('collects referenced env vars and redacts secrets from arbitrary text', () => {
    const vars = collectConnectorEnvVarNames({
      connectors: [
        { id: 'gh', type: 'github', enabled: true, auth: { type: 'bearer', secretRef: 'env:GITHUB_TOKEN' } },
        { id: 'off', type: 'http', enabled: false, auth: { type: 'bearer', secretRef: 'env:IGNORED_TOKEN' } },
        { id: 'm', type: 'mcp', enabled: true, transport: 'stdio', secretEnv: { A: 'env:MCP_KEY', B: 'store:m' } }
      ]
    });
    assert.deepEqual(vars, ['GITHUB_TOKEN', 'MCP_KEY']);
    assert.equal(
      redactConnectorSecrets('Authorization: Bearer my-secret-value-999 failed', ['my-secret-value-999']).includes('my-secret-value-999'),
      false
    );
    assert.match(
      redactConnectorSecrets('Authorization: Bearer my-secret-value-999 failed', ['my-secret-value-999']),
      /\[REDACTED\]/u
    );
    assert.deepEqual(
      redactRuntimeArgv(['connector', 'set-secret', '--connector-id', 'gh', '--secret-value', 'topsecret']),
      ['connector', 'set-secret', '--connector-id', 'gh', '--secret-value', '[REDACTED]']
    );
  });
});

describe('ConnectorHost: GitHub & HTTP adapters, approval lease gating & MCP stdio', () => {
  it('registers GitHub read/write tools, injects auth header, redacts echoed secrets, and gates writes behind lease', async () => {
    const calls = [];
    const secret = 'ghp_TestSecretEchoGuard1234567890';
    const mockFetch = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.endsWith('/repos/acme/demo')) {
        return new Response(JSON.stringify({
          full_name: 'acme/demo',
          description: `repo desc leaked ${secret}`,
          default_branch: 'main',
          stargazers_count: 42,
          open_issues_count: 3,
          html_url: 'https://github.com/acme/demo'
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/repos/acme/demo/issues') && init.method === 'POST') {
        return new Response(JSON.stringify({
          number: 101,
          title: 'Created Issue',
          html_url: 'https://github.com/acme/demo/issues/101'
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ login: 'octocat' }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const config = {
      schemaVersion: '1.0',
      connectors: [
        {
          id: 'gh',
          name: 'GitHub',
          type: 'github',
          enabled: true,
          baseUrl: 'https://api.github.com',
          defaultOwner: 'acme',
          defaultRepo: 'demo',
          auth: { type: 'bearer', secretRef: 'store:gh' },
          allowWrite: true
        }
      ]
    };

    const leaseEvents = [];
    const leaseProvider = async ({ capability, request }) => {
      leaseEvents.push({ phase: 'request', capability, request });
      return { id: 'lease-1', capability };
    };
    leaseProvider.canLease = (cap) => cap === CAPABILITIES.NETWORK;

    const registry = createToolRegistry({ allowSideEffects: true });
    const host = createConnectorHost({ config, secrets: { gh: secret }, fetchImpl: mockFetch });
    const { statuses } = await host.connectAndRegister(registry, {
      leaseProvider,
      onLeaseStarted: (e) => leaseEvents.push({ phase: 'started', capability: e.capability }),
      onLeaseConsumed: (e) => leaseEvents.push({ phase: 'consumed', capability: e.capability })
    });

    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].state, 'READY', statuses[0].error);
    assert.equal(registry.has('connector.list'), true);
    assert.equal(registry.has('connector.gh.get_repo'), true);
    assert.equal(registry.has('connector.gh.create_issue'), true);

    // Read tool works without lease and redacts echoed secret
    const repoRes = await registry.invoke('connector.gh.get_repo', {});
    assert.equal(repoRes.ok, true);
    assert.equal(repoRes.repo.stars, 42);
    assert.equal(repoRes.repo.description.includes(secret), false);
    assert.equal(repoRes.repo.description.includes('[REDACTED]'), true);
    assert.equal(calls[0].headers.Authorization, `Bearer ${secret}`);
    assert.equal(leaseEvents.length, 0);

    // Write tool goes through lease & never puts secret into leaseRequest
    const issueRes = await registry.invoke('connector.gh.create_issue', { title: 'Bug report', body: 'Details' });
    assert.equal(issueRes.ok, true);
    assert.equal(issueRes.issue.number, 101);
    assert.equal(leaseEvents.length, 3);
    assert.equal(leaseEvents[0].capability, CAPABILITIES.NETWORK);
    assert.equal(leaseEvents[0].request.connectorId, 'gh');
    assert.equal(leaseEvents[0].request.connectorTool, 'create_issue');
    assert.equal(JSON.stringify(leaseEvents[0].request).includes(secret), false);

    // testConnectorConnection works
    const probe = await testConnectorConnection(config.connectors[0], { secrets: { gh: secret }, fetchImpl: mockFetch });
    assert.equal(probe.ok, true);
    assert.match(probe.summary, /octocat/u);

    // Prompt guidance summarizes connector tools
    const guidance = buildConnectorPromptGuidance(statuses);
    assert.match(guidance, /connector\.gh\.get_repo/u);
    assert.match(guidance, /connector\.gh\.create_issue/u);

    await host.close();
  });

  it('fails closed on connector writes when no lease provider is supplied and hides write tools when allowWrite=false', async () => {
    const config = {
      schemaVersion: '1.0',
      connectors: [
        {
          id: 'ro-http',
          type: 'http',
          baseUrl: 'https://api.example.com',
          allowWrite: false
        },
        {
          id: 'rw-http',
          type: 'http',
          baseUrl: 'https://hooks.example.com',
          allowWrite: true
        }
      ]
    };
    const registry = createToolRegistry({ allowSideEffects: true });
    const host = createConnectorHost({
      config,
      fetchImpl: async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    });
    await host.connectAndRegister(registry, {});

    assert.equal(registry.has('connector.ro-http.get'), true);
    assert.equal(registry.has('connector.ro-http.request'), false);
    assert.equal(registry.has('connector.rw-http.request'), true);

    // Calling write tool without leaseProvider must fail closed
    await assert.rejects(
      () => registry.invoke('connector.rw-http.request', { method: 'POST', path: '/notify', bodyJson: '{"text":"hi"}' }),
      /SAFETY_LEASE_REQUIRED/u
    );

    // Origin escape attempt is rejected
    await assert.rejects(
      () => registry.invoke('connector.ro-http.get', { path: 'https://evil.example.org/steal' }),
      /SAFETY_NETWORK_INVALID/u
    );

    await host.close();
  });

  it('forces mandatory approval for connector side effects even under FULL_ACCESS', async () => {
    await withTempDir(async (dir) => {
      const monitor = new RuntimeSafetyMonitor({
        mode: EXECUTION_MODES.CONTROLLED,
        workspaceRoot: dir,
        allowedCapabilities: [CAPABILITIES.NETWORK],
        allowedNetworkTargets: [{ host: '*' }]
      });
      let receivedApprovalCall;
      const leaseProvider = createExplicitLeaseProvider({
        monitor,
        capabilities: [CAPABILITIES.NETWORK],
        networkTargets: [{ host: '*' }],
        getWorkspaceAccessMode: async () => 'FULL_ACCESS',
        requestApproval: async (payload) => {
          receivedApprovalCall = payload;
          return { approved: true };
        }
      });

      const lease = await leaseProvider({
        capability: CAPABILITIES.NETWORK,
        request: {
          host: 'api.github.com',
          scheme: 'https',
          method: 'POST',
          path: '/repos/acme/demo/issues',
          connectorId: 'gh',
          connectorType: 'github',
          connectorTool: 'create_issue'
        }
      });

      assert.ok(lease);
      assert.equal(receivedApprovalCall.requireApproval, true);
      assert.equal(receivedApprovalCall.mandatoryApproval, true);
      assert.ok(receivedApprovalCall.policyReasonCodes.includes('CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED'));
    });
  });

  it('connects a real stdio MCP connector, separates readOnly vs approval-gated write tools, and isolates secretEnv', async () => {
    await withTempDir(async (dir) => {
      const serverScript = join(dir, 'mock-mcp-server.mjs');
      await writeFile(serverScript, `
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-mcp', version: '1.0.0' }
      }
    });
  } else if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'ping',
            description: 'Read-only ping',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, additionalProperties: false }
          },
          {
            name: 'mutate',
            description: 'Write mutation',
            inputSchema: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'], additionalProperties: false }
          }
        ]
      }
    });
  } else if (msg.method === 'tools/call') {
    const token = process.env.MOCK_TOKEN || 'missing';
    if (msg.params?.name === 'ping') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong:' + (msg.params.arguments?.msg ?? '') + ' token=' + token }] } });
    } else if (msg.params?.name === 'mutate') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'mutated:' + msg.params.arguments?.item }] } });
    }
  }
});
`, 'utf8');

      const config = {
        schemaVersion: '1.0',
        connectors: [
          {
            id: 'localmcp',
            name: 'Local MCP',
            type: 'mcp',
            enabled: true,
            transport: 'stdio',
            command: process.execPath,
            args: [serverScript],
            secretEnv: { MOCK_TOKEN: 'store:localmcp' },
            allowWrite: true
          }
        ]
      };
      const leasedCalls = [];
      const leaseProvider = async ({ capability, request }) => {
        leasedCalls.push({ capability, request });
        return { id: 'lease-mcp', capability };
      };
      leaseProvider.canLease = () => true;

      const registry = createToolRegistry({ allowSideEffects: true });
      const host = createConnectorHost({
        config,
        secrets: { localmcp: 'super-secret-mcp-token-888' }
      });
      try {
        const { statuses } = await host.connectAndRegister(registry, { leaseProvider });
        assert.equal(statuses[0].state, 'READY', statuses[0].error);
        assert.equal(statuses[0].tools.length, 2);

        const defs = registry.list();
        const pingDef = defs.find((d) => d.name === 'connector.localmcp.ping');
        const mutateDef = defs.find((d) => d.name === 'connector.localmcp.mutate');
        assert.equal(pingDef.readOnly, true);
        assert.equal(mutateDef.readOnly, false);

        // Read-only call runs without lease and redacts secret if echoed
        const pingOut = await registry.invoke('connector.localmcp.ping', { msg: 'hello' });
        assert.equal(pingOut.ok, true);
        assert.match(pingOut.text, /pong:hello/u);
        assert.equal(pingOut.text.includes('super-secret-mcp-token-888'), false);
        assert.match(pingOut.text, /\[REDACTED\]/u);
        assert.equal(leasedCalls.length, 0);

        // Write call goes through lease
        const mutateOut = await registry.invoke('connector.localmcp.mutate', { item: 'ticket-1' });
        assert.equal(mutateOut.ok, true);
        assert.equal(mutateOut.text, 'mutated:ticket-1');
        assert.equal(leasedCalls.length, 1);
        assert.equal(leasedCalls[0].request.connectorId, 'localmcp');
        assert.equal(leasedCalls[0].request.connectorTool, 'mutate');
      } finally {
        await host.close();
      }
    });
  });

  it('allows read-only connector tools in research/lookup/readonly profiles and blocks write connector tools', () => {
    const readDef = { readOnly: true };
    const writeDef = { readOnly: false };
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'connector.list', readDef), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'connector.gh.get_repo', readDef), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'connector.gh.create_issue', writeDef), false);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_LOOKUP, 'connector.gh.get_repo', readDef), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_READONLY, 'connector.gh.get_repo', readDef), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_READONLY, 'connector.gh.create_issue', writeDef), false);
  });

  it('dispatches host connector commands in-process safely', async () => {
    assert.equal(isInProcessSafeCommand('connector'), true);
    assert.equal(isInProcessSafeCommand('connectors'), true);
    await withTempDir(async (dir) => {
      const configPath = join(dir, 'connectors.json');
      const tpl = await dispatchHostCommand('connector', { args: ['templates'], onStdout: () => {} });
      assert.equal(tpl.ok, true);
      assert.equal(tpl.templates.length, CONNECTOR_TEMPLATES.length);

      const created = await dispatchHostCommand('connector', {
        args: ['create', '--template', 'github', '--connector-id', 'my-gh', '--default-owner', 'acme', '--connectors-config', configPath],
        onStdout: () => {}
      });
      assert.equal(created.ok, true);
      assert.equal(created.connector.id, 'my-gh');

      const listed = await dispatchHostCommand('connector', {
        args: ['list', '--connectors-config', configPath],
        onStdout: () => {}
      });
      assert.equal(listed.ok, true);
      assert.equal(listed.connectors.length, 1);

      const disabled = await dispatchHostCommand('connector', {
        args: ['disable', '--connector-id', 'my-gh', '--connectors-config', configPath],
        onStdout: () => {}
      });
      assert.equal(disabled.ok, true);
      assert.equal(disabled.connector.enabled, false);

      const deleted = await dispatchHostCommand('connector', {
        args: ['delete', '--connector-id', 'my-gh', '--connectors-config', configPath],
        onStdout: () => {}
      });
      assert.equal(deleted.ok, true);
      assert.equal(deleted.deleted, true);

      const empty = await loadConnectorsConfig(configPath);
      assert.equal(empty.connectors.length, 0);
    });
  });
});
