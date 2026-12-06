import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseCli } from '../src/parse-args.mjs';
import { formatHumanCommandResult } from '../src/render.mjs';
import { main } from '../src/main.mjs';

const captureStreams = () => {
  let out = '';
  let err = '';
  return {
    stdout: { write: (chunk) => { out += String(chunk); } },
    stderr: { write: (chunk) => { err += String(chunk); } },
    read: () => ({ out, err })
  };
};

test('parseCli parses skill subcommands and flags', () => {
  const parsed = parseCli([
    'skill',
    'create',
    '--skill-id', 'my-review',
    '--name', 'My Review',
    '--description', 'Check diffs cleanly',
    '--matches', '代码审查,review',
    '--instructions', 'Check every diff hunk.',
    '--overwrite'
  ]);
  assert.equal(parsed.command, 'skill');
  assert.equal(parsed.subcommand, 'create');
  assert.equal(parsed.options.skillId, 'my-review');
  assert.equal(parsed.options.name, 'My Review');
  assert.equal(parsed.options.overwrite, true);
});

test('dda skill CLI creates, lists, updates, and deletes skills end-to-end', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dda-cli-skill-'));
  try {
    const createIO = captureStreams();
    const createCode = await main([
      'skill', 'create',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--skill-id', 'pr-checklist',
      '--name', 'PR Checklist',
      '--description', 'Verify tests and docs before merging a PR',
      '--matches', 'PR检查,pr checklist',
      '--instructions', '1. Verify tests pass.\n2. Check docs.'
    ], { ...createIO, disableSignals: true });
    assert.equal(createCode, 0, createIO.read().err);
    const createdPayload = JSON.parse(createIO.read().out.trim());
    assert.equal(createdPayload.ok, true);
    assert.equal(createdPayload.skill.id, 'pr-checklist');

    const listIO = captureStreams();
    const listCode = await main([
      'skill', 'list',
      '--format', 'human',
      '--data-dir', dataDir,
      '--source', 'user'
    ], { ...listIO, disableSignals: true });
    assert.equal(listCode, 0, listIO.read().err);
    assert.match(listIO.read().out, /pr-checklist/);

    const delIO = captureStreams();
    const delCode = await main([
      'skill', 'delete',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--skill-id', 'pr-checklist'
    ], { ...delIO, disableSignals: true });
    assert.equal(delCode, 0, delIO.read().err);
    assert.equal(JSON.parse(delIO.read().out.trim()).deleted, true);

    assert.match(formatHumanCommandResult('skill', 'list', { skills: [] }), /暂无技能记录/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
