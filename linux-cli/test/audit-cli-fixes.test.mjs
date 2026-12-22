import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { parseCli } from '../src/parse-args.mjs';
import { describeApproval } from '../src/approval.mjs';
import { humanEventLine } from '../src/render.mjs';
import { createStdioApprovalIO } from '../src/terminal-approval.mjs';
import { EXIT, exitCodeForError as cliExitCodeForError } from '../src/exit-codes.mjs';
import { EXIT_CODES, exitCodeForError as modelExitCodeForError } from '../../packages/harness-model/src/exit-codes.mjs';

test('parseCli accepts REQUIRE_APPROVAL access mode', () => {
  const parsed = parseCli(['task', '--prompt', 'hello', '--access-mode', 'REQUIRE_APPROVAL']);
  assert.equal(parsed.options.accessMode, 'REQUIRE_APPROVAL');
});

test('parseCli accepts --force-resume and --strict-recovery boolean flags', () => {
  const parsed = parseCli(['task', '--thread-id', 't-1', '--resume', '--force-resume', '--prompt', '继续']);
  assert.equal(parsed.options.threadId, 't-1');
  assert.equal(parsed.options.resume, true);
  assert.equal(parsed.options.forceResume, true);
  assert.equal(parsed.options.prompt, '继续');

  const strict = parseCli(['task', '--thread-id', 't-1', '--resume', '--strict-recovery']);
  assert.equal(strict.options.strictRecovery, true);
});

test('describeApproval strips ANSI/OSC VT control sequences from payload fields', () => {
  const text = describeApproval({
    payload: {
      requestId: 'req-1',
      requestDigest: 'sha256:' + 'a'.repeat(64),
      command: '\x1b[31mrm -rf /\x1b[0m\x1b]0;fake title\x07',
      path: 'safe\x1b[2Jpath'
    }
  });
  assert.equal(text.includes('\x1b'), false);
  assert.equal(text.includes('\x07'), false);
  assert.match(text, /rm -rf \//);
  assert.match(text, /safepath/);
});

test('createStdioApprovalIO discards stale pre-buffered lines on interactive TTY but preserves non-TTY piped input', async () => {
  // Interactive TTY: pre-buffered 'y\n' must be discarded
  const ttyIn = new PassThrough();
  const ttyOut = new PassThrough();
  ttyIn.isTTY = true;
  ttyOut.isTTY = true;
  const ttyIo = createStdioApprovalIO({ stdin: ttyIn, stderr: ttyOut });
  // Prime reader and pre-buffer a line before asking
  const firstPromise = ttyIo.readApprovalLine();
  ttyIn.write('n\n');
  assert.equal(await firstPromise, 'n');
  // Now buffer a stale 'y\n' while no prompt is active
  ttyIn.write('y\n');
  await new Promise((r) => setTimeout(r, 20));
  const secondPromise = ttyIo.readApprovalLine();
  // Wait for the queued prompt to become active, then send fresh answer 'n\n'
  await new Promise((r) => setTimeout(r, 20));
  ttyIn.write('n\n');
  assert.equal(await secondPromise, 'n');
  ttyIo.close();

  // Non-TTY piped stdin: pre-buffered lines still work
  const pipeIn = new PassThrough();
  const pipeOut = new PassThrough();
  const pipeIo = createStdioApprovalIO({ stdin: pipeIn, stderr: pipeOut });
  const p1 = pipeIo.readApprovalLine();
  pipeIn.write('y\nn\n');
  assert.equal(await p1, 'y');
  assert.equal(await pipeIo.readApprovalLine(), 'n');
  pipeIo.close();
});

test('linux-cli and harness-model exit-code mappings agree on aligned error codes', () => {
  const aligned = [
    ['VERIFICATION_REQUIRED', EXIT.RUNTIME_ERROR, EXIT_CODES.RUNTIME_ERROR],
    ['EXECUTION_MODE_INVALID', EXIT.USAGE_ERROR, EXIT_CODES.USAGE_ERROR],
    ['AGENT_MODE_INVALID', EXIT.USAGE_ERROR, EXIT_CODES.USAGE_ERROR],
    ['PAUSED_UNSUPPORTED', EXIT.PROTOCOL_ERROR, EXIT_CODES.PROTOCOL_ERROR],
    ['SQLITE_BUSY', EXIT.STORAGE_ERROR, EXIT_CODES.STORAGE_ERROR],
    ['HARNESS_STORE_LIMIT', EXIT.STORAGE_ERROR, EXIT_CODES.STORAGE_ERROR]
  ];
  for (const [code, cliExpected, modelExpected] of aligned) {
    assert.equal(cliExitCodeForError(code), cliExpected, `linux-cli ${code}`);
    assert.equal(modelExitCodeForError(code), modelExpected, `harness-model ${code}`);
    assert.equal(cliExitCodeForError(code), modelExitCodeForError(code), `parity ${code}`);
  }
});

test('describeApproval and humanEventLine include concrete network request URL and preview', () => {
  const approvalEvent = {
    kind: 'approval.requested',
    payload: {
      requestId: 'req-net-1',
      requestDigest: 'sha256:' + 'b'.repeat(64),
      capability: 'network.request',
      toolName: 'network.request',
      risk: 'HIGH',
      scheme: 'https',
      host: 'api.example.com',
      port: 8443,
      method: 'POST',
      path: '/v1/run?dry=1',
      networkUrl: 'https://api.example.com:8443/v1/run?dry=1',
      networkPreview: '请求：POST https://api.example.com:8443/v1/run?dry=1\n请求体（12 字节）：\n{"a":"test"}'
    }
  };
  const described = describeApproval(approvalEvent);
  assert.match(described, /操作 network\.request/u);
  assert.match(described, /目标 POST https:\/\/api\.example\.com:8443\/v1\/run\?dry=1/u);
  assert.match(described, /请求体（12 字节）/u);
  assert.equal(described.includes('路径 /v1/run?dry=1'), false);

  const approvalLine = humanEventLine(approvalEvent);
  assert.match(approvalLine, /等待审批\s+network\.request\s+POST https:\/\/api\.example\.com:8443\/v1\/run\?dry=1/u);

  const toolLine = humanEventLine({
    kind: 'tool.call_requested',
    payload: {
      name: 'network.request',
      method: 'GET',
      url: 'https://docs.example.com/api'
    }
  });
  assert.match(toolLine, /工具调用\s+network\.request\s+GET https:\/\/docs\.example\.com\/api/u);
});
