import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { loadArkTS } from './sdk-host.mjs';

const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
const { parseProjectCommand, runProjectCommand } = loadArkTS('services/LocalCommandExecutor');

test('manual input preserves quoted project paths and rejects shell composition', () => {
  assert.deepEqual(parseProjectCommand('  git hash-object "/My Notes/中.txt"  '),
    { command: 'git', args: ['hash-object', '/My Notes/中.txt'] });
  assert.deepEqual(parseProjectCommand("wc -l 'my note.txt'"), { command: 'wc', args: ['-l', 'my note.txt'] });
  for (const line of ['cat "/open', 'cat ""', 'ls | wc', 'pwd && ls', 'cat x;ls', 'cat `foo`',
    'cat "$(pwd)"', 'pwd\nls', 'cat /../etc/f']) { assert.throws(() => parseProjectCommand(line)); }
});

test('git hash-object returns the same unfiltered text blob ID as Windows Git', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-blob-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir });
  await workspace.initialize();
  for (const [name, text] of [['empty.txt', ''], ['unicode.txt', '\uFEFF中文🙂\r\nnext\n']]) {
    await workspace.createFile('/' + name, text);
    const { stdout } = await promisify(execFile)('git', ['-c', 'core.autocrlf=false', 'hash-object', name],
      { cwd: join(filesDir, 'workspace') });
    assert.deepEqual(await runProjectCommand(workspace, 'git', ['hash-object', name]), {
      exitCode: 0, stdout: stdout.trim() + '\n', stderr: '', truncated: false
    });
  }
  assert.equal((await runProjectCommand(workspace, 'git', ['status'])).exitCode, 0);
  assert.equal((await runProjectCommand(workspace, 'git', ['push'])).exitCode, 2);
  assert.equal((await runProjectCommand(workspace, 'git', ['hash-object', '-w'])).exitCode, 2);
});

test('project commands inspect the current project and return real exit status', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-commands-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir }, 'p-1');
  await workspace.initialize();
  await workspace.createFile('/docs/中.txt', '甲 beta\n乙');
  await workspace.createFile('/settings.json', '{"name":1}');
  const run = (command, ...args) => runProjectCommand(workspace, command, args);
  assert.equal((await run('pwd')).stdout, '/\n');
  assert.equal((await run('ls')).stdout, 'docs/\nsettings.json\n');
  assert.equal((await run('ls', './docs')).stdout, '中.txt\n');
  assert.equal((await run('cat', 'docs/中.txt')).stdout, '甲 beta\n乙');
  assert.equal((await run('wc', '/docs/中.txt')).stdout, '1 3 12 /docs/中.txt\n');
  assert.equal((await run('wc', '-c', '/docs/中.txt')).stdout, '12 /docs/中.txt\n');
  assert.equal((await run('check-json', '/settings.json')).exitCode, 0);
  assert.equal((await run('check-json', '/docs/中.txt')).exitCode, 1);
  await workspace.createFile('/script.js', 'throw new Error("must never run");\n');
  await workspace.createFile('/bad.js', 'const broken = ;\n');
  assert.equal((await run('check-js', '/script.js')).exitCode, 0);
  const invalidScript = await run('check-js', '/bad.js');
  assert.equal(invalidScript.exitCode, 1);
  assert.equal(invalidScript.stdout, '');
  assert.match(invalidScript.stderr, /\/bad\.js:1:\d+/);
  assert.equal((await run('cat', '/missing.txt')).exitCode, 1);
  const other = new LocalWorkspace({ filesDir }, 'p-2');
  await other.initialize();
  assert.equal((await runProjectCommand(other, 'cat', ['/settings.json'])).exitCode, 1);
  const prefix = 'a'.repeat(49151);
  await workspace.createFile('/long.txt', prefix + '🙂tail');
  assert.deepEqual(await run('cat', '/long.txt'), { exitCode: 0, stdout: prefix, stderr: '', truncated: true });
});

test('expanded built-in commands support common flags, file operations, and read-only git metadata', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-expanded-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir }, 'p-3');
  await workspace.initialize();
  await workspace.createFile('/src/app.js', 'alpha\nbeta\nAlpha\ngamma\n');
  await workspace.createFile('/src/sub/util.ts', 'export const x = 1;\n');
  await workspace.writeWorkspaceGitMetadata('HEAD', 'ref: refs/heads/feat/test\n');
  await workspace.writeWorkspaceGitMetadata('config', '[remote "origin"]\n\turl = https://github.com/org/repo.git\n');

  const run = (command, ...args) => runProjectCommand(workspace, command, args);

  // ls with flags (sensitive .git directory is hidden from model-callable listing)
  const lsAll = await run('ls', '-la', '/');
  assert.equal(lsAll.exitCode, 0);
  assert.doesNotMatch(lsAll.stdout, /\.git\//);
  assert.match(lsAll.stdout, /drwxr-xr-x\s+src\//);
  const lsRec = await run('ls', '-R', '/src');
  assert.equal(lsRec.exitCode, 0);
  assert.match(lsRec.stdout, /util\.ts/);

  // tree
  const treeRes = await run('tree', '-L', '2', '/');
  assert.equal(treeRes.exitCode, 0);
  assert.match(treeRes.stdout, /src\//);
  assert.match(treeRes.stdout, /app\.js/);

  // find with -name, -type, -maxdepth
  const findJs = await run('find', '/src', '-name', '*.js', '-type', 'f', '-maxdepth', '2');
  assert.equal(findJs.exitCode, 0);
  assert.equal(findJs.stdout, '/src/app.js\n');

  // grep / rg with flags
  const grepIn = await run('grep', '-rni', 'alpha', '/src');
  assert.equal(grepIn.exitCode, 0);
  assert.match(grepIn.stdout, /\/src\/app\.js:1:alpha/);
  assert.match(grepIn.stdout, /\/src\/app\.js:3:Alpha/);
  const grepCount = await run('rg', '-ic', 'alpha', '/src');
  assert.equal(grepCount.exitCode, 0);
  assert.equal(grepCount.stdout, '/src/app.js:2\n');

  // cat -n, head -2, tail -n2, sed -n
  assert.match((await run('cat', '-n', '/src/app.js')).stdout, /1\talpha/);
  assert.equal((await run('head', '-2', '/src/app.js')).stdout, 'alpha\nbeta\n');
  assert.equal((await run('tail', '-n2', '/src/app.js')).stdout, 'gamma\n\n');
  assert.equal((await run('sed', '-n', '2,3p', '/src/app.js')).stdout, 'beta\nAlpha\n');

  // stat, sort, uniq, echo
  assert.match((await run('stat', '/src/app.js')).stdout, /Type: file/);
  assert.equal((await run('sort', '-fu', '/src/app.js')).stdout, 'alpha\nbeta\ngamma\n');
  assert.equal((await run('echo', 'hello', 'harmony')).stdout, 'hello harmony\n');

  // mkdir, touch, cp, diff, mv, rm
  assert.equal((await run('mkdir', '-p', '/tmp/nested')).exitCode, 0);
  assert.equal((await run('touch', '/tmp/nested/empty.txt')).exitCode, 0);
  assert.equal((await run('cp', '/src/app.js', '/tmp/copy.js')).exitCode, 0);
  assert.equal((await run('diff', '-u', '/src/app.js', '/tmp/copy.js')).exitCode, 0);
  assert.equal((await run('diff', '-q', '/src/app.js', '/tmp/nested/empty.txt')).exitCode, 1);
  assert.equal((await run('mv', '/tmp/copy.js', '/tmp/moved.js')).exitCode, 0);
  assert.equal((await run('rm', '/tmp/moved.js')).exitCode, 0);
  assert.equal((await run('rm', '-f', '/tmp/does-not-exist.js')).exitCode, 0);

  // read-only git metadata
  assert.match((await run('git', 'status')).stdout, /On branch feat\/test/);
  assert.equal((await run('git', 'branch', '--show-current')).stdout, 'feat/test\n');
  assert.equal((await run('git', 'rev-parse', '--abbrev-ref', 'HEAD')).stdout, 'feat/test\n');
  assert.match((await run('git', 'remote', '-v')).stdout, /https:\/\/github\.com\/org\/repo\.git/);
  assert.equal((await run('git', 'config', '--get', 'remote.origin.url')).stdout, 'https://github.com/org/repo.git\n');

  // host-only binaries explain HarmonyOS sandbox limitation clearly
  const nodeRes = await run('node', '--version');
  assert.equal(nodeRes.exitCode, 2);
  assert.match(nodeRes.stderr, /鸿蒙本机沙箱不支持直接运行外部宿主程序「node」/);
});

test('unavailable files and unsupported command forms cannot access host resources', async () => {
  let reads = 0;
  const denied = { read() { reads++; throw Object.assign(new Error('private device path'), { code: 13900013 }); } };
  const failure = await runProjectCommand(denied, 'cat', ['/protected']);
  assert.equal(failure.exitCode, 1);
  assert.match(failure.stderr, /没有读取权限/);
  assert.doesNotMatch(failure.stderr, /private device path/);
  for (const [cmd, argv] of [['sh', ['-c', 'pwd']], ['pwd;ls', []], ['cat', ['/../x']],
    ['cat', ['file:///outside']], ['cat', ['C:\\external']], ['cat', ['/x; pwd']], ['cat', ['/x|wc']],
    ['ls', ['/x', '&&']], ['wc', ['-x', '/x']], ['pwd', ['/x']], ['cat', [42]],
    ['cat', ['/.pending-stage']], ['cat', ['/x\ny']]]) {
    const result = await runProjectCommand(denied, cmd, argv);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, '');
  }
  assert.equal(reads, 1);
});

test('stat reports exact size for large and binary files and git hash-object accepts multiple files including empty files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-hm-stat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: dir }, 'p-504');
  await workspace.initialize();
  const bigText = 'const a = "' + 'z'.repeat(300 * 1024) + '";\n';
  await workspace.createFile('/big.ts', bigText);
  await workspace.createFile('/empty.log', '');
  const binPath = join(workspace.activeRoot(), 'sample.bin');
  await writeFile(binPath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0x10]));

  const statBig = await runProjectCommand(workspace, 'stat', ['/big.ts', '/sample.bin', '/empty.log']);
  assert.equal(statBig.exitCode, 0, statBig.stderr);
  assert.match(statBig.stdout, new RegExp('Size: ' + Buffer.byteLength(bigText) + ' bytes'));
  assert.match(statBig.stdout, /File: \/sample\.bin\nType: file\nSize: 5 bytes/);
  assert.match(statBig.stdout, /File: \/empty\.log\nType: file\nSize: 0 bytes\nLines: 0/);

  const multiHash = await runProjectCommand(workspace, 'git', ['hash-object', '/empty.log', '/big.ts']);
  assert.equal(multiHash.exitCode, 0, multiHash.stderr);
  const hashLines = multiHash.stdout.trim().split('\n');
  assert.equal(hashLines.length, 2);
  assert.equal(hashLines[0], 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
});
