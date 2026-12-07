import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCli } from '../src/parse-args.mjs';
import { main } from '../src/main.mjs';

const sink = () => {
  let text = '';
  return {
    write(chunk) { text += String(chunk); return true; },
    get text() { return text; }
  };
};

test('parseCli parses council subcommands and flags', () => {
  const parsed = parseCli([
    'council', 'create',
    '--council-id', 'my-council',
    '--name', '我的专家团',
    '--description', '定制评审',
    '--rounds', '2',
    '--model-diversity', 'prefer_distinct',
    '--experts', '[{"name":"A","lens":"L1"},{"name":"B","lens":"L2"}]'
  ]);
  assert.equal(parsed.command, 'council');
  assert.equal(parsed.subcommand, 'create');
  assert.equal(parsed.options.councilId, 'my-council');
  assert.equal(parsed.options.rounds, '2');
  assert.equal(parsed.options.modelDiversity, 'prefer_distinct');
});

test('dda council CLI creates, lists, inspects, updates, and deletes custom councils end-to-end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-cli-council-'));
  const dataDir = join(root, 'data');
  const expertsJson = JSON.stringify([
    { name: '架构专家', role: 'Architect', lens: '检查模块边界与扩展性' },
    { name: '安全专家', role: 'Security', lens: '检查权限隔离与注入面' }
  ]);
  try {
    const out1 = sink();
    const err1 = sink();
    const code1 = await main([
      'council', 'create',
      '--data-dir', dataDir,
      '--council-id', 'my-panel',
      '--name', '定制架构安全团',
      '--description', '用于新模块上线前评审',
      '--matches', '上线评审,架构安全团',
      '--rounds', '2',
      '--experts', expertsJson,
      '--format', 'jsonl'
    ], { stdout: out1, stderr: err1, disableSignals: true });
    assert.equal(code1, 0, out1.text + err1.text);
    const created = JSON.parse(out1.text.trim());
    assert.equal(created.ok, true);
    assert.equal(created.council.id, 'my-panel');

    const out2 = sink();
    const err2 = sink();
    const code2 = await main([
      'council', 'list', '--data-dir', dataDir, '--source', 'all', '--format', 'human'
    ], { stdout: out2, stderr: err2, disableSignals: true });
    assert.equal(code2, 0, out2.text + err2.text);
    assert.match(out2.text, /my-panel\s+\[user\]\s+定制架构安全团/u);
    assert.match(out2.text, /architecture\s+\[builtin\]/u);

    const out3 = sink();
    const err3 = sink();
    const code3 = await main([
      'council', 'update', '--data-dir', dataDir, '--council-id', 'my-panel', '--rounds', '1', '--format', 'jsonl'
    ], { stdout: out3, stderr: err3, disableSignals: true });
    assert.equal(code3, 0, out3.text + err3.text);
    assert.equal(JSON.parse(out3.text.trim()).council.rounds, 1);

    const out4 = sink();
    const err4 = sink();
    const code4 = await main([
      'council', 'delete', '--data-dir', dataDir, '--council-id', 'my-panel', '--format', 'human'
    ], { stdout: out4, stderr: err4, disableSignals: true });
    assert.equal(code4, 0, out4.text + err4.text);
    assert.match(out4.text, /已删除专家团\s+my-panel/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
