#!/usr/bin/env node
// L4 packaging starter.
//
// Assembles a self-contained, runnable tree from the in-repo `linux-cli` and
// its sibling `runtime` (the CLI imports `../../runtime/src/...`, so both must
// ship together) and emits a `.tar.gz` plus a `bin/dda` wrapper. This is the
// first installable artifact: extract it, add `bin/` to PATH, and run `dda`.
//
// This intentionally does NOT produce a .deb, AppImage, or Node SEA — those are
// not shipped. It also is not a plain `npm pack` of `linux-cli` alone, which
// would omit the runtime and not run.

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGzip } from 'node:zlib';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../..');
export const LINUX_CLI_ROOT = resolve(HERE, '..');
export const RUNTIME_ROOT = join(REPO_ROOT, 'runtime');
export const PACKAGES_ROOT = join(REPO_ROOT, 'packages');
// Extracted harness packages the bundled runtime depends on at runtime. They
// are dependency-free (node built-ins only) and ship as plain source trees.
export const HARNESS_PACKAGES = Object.freeze(['harness-model', 'harness-core']);

const WRAPPER = `#!/bin/sh
# dda launcher: run the bundled Node entry with the host Node (>=24 required).
here=$(cd "$(dirname "$0")" && pwd)
exec node "$here/../linux-cli/bin/dda.mjs" "$@"
`;

const CMD_WRAPPER = `@echo off\r\nsetlocal\r\nnode "%~dp0..\\linux-cli\\bin\\dda.mjs" %*\r\n`;

async function readVersion() {
  const pkg = JSON.parse(await readFile(join(LINUX_CLI_ROOT, 'package.json'), 'utf8'));
  return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
}

async function copyTree(from, to, { link = false } = {}) {
  if (link) {
    await mkdir(dirname(to), { recursive: true });
    try {
      await symlink(from, to, process.platform === 'win32' ? 'junction' : 'dir');
      return;
    } catch (error) {
      if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
    }
  }
  await cp(from, to, { recursive: true, dereference: false });
}

// Build the staging tree under `stageDir`. When `linkNodeModules` is true the
// runtime dependencies are symlinked instead of copied — used by the smoke test
// to stay fast; the shipped tarball always copies them in.
export async function stageArtifact({ stageDir, linkNodeModules = false } = {}) {
  const version = await readVersion();
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  await copyTree(join(LINUX_CLI_ROOT, 'bin'), join(stageDir, 'linux-cli', 'bin'));
  await copyTree(join(LINUX_CLI_ROOT, 'src'), join(stageDir, 'linux-cli', 'src'));
  await copyTree(join(LINUX_CLI_ROOT, 'package.json'), join(stageDir, 'linux-cli', 'package.json'));
  await copyTree(join(LINUX_CLI_ROOT, 'README.md'), join(stageDir, 'linux-cli', 'README.md'));

  await copyTree(join(RUNTIME_ROOT, 'src'), join(stageDir, 'runtime', 'src'));
  await copyTree(join(RUNTIME_ROOT, 'package.json'), join(stageDir, 'runtime', 'package.json'));

  // The runtime imports the extracted harness packages via `../../packages/...`,
  // so they must ship alongside `runtime/` with the same relative layout or the
  // bundled entry fails module resolution at startup.
  for (const pkg of HARNESS_PACKAGES) {
    await copyTree(join(PACKAGES_ROOT, pkg, 'src'), join(stageDir, 'packages', pkg, 'src'));
    await copyTree(join(PACKAGES_ROOT, pkg, 'package.json'), join(stageDir, 'packages', pkg, 'package.json'));
  }

  const runtimeModules = join(RUNTIME_ROOT, 'node_modules');
  try {
    await stat(runtimeModules);
  } catch {
    throw new Error('RUNTIME_DEPENDENCIES_MISSING: run `npm install` in runtime/ before packaging');
  }
  await copyTree(runtimeModules, join(stageDir, 'runtime', 'node_modules'), { link: linkNodeModules });

  await mkdir(join(stageDir, 'bin'), { recursive: true });
  const stagedEntry = join(stageDir, 'linux-cli', 'bin', 'dda.mjs');
  const entryText = (await readFile(stagedEntry, 'utf8')).replace(/\r\n/gu, '\n');
  await writeFile(stagedEntry, entryText, { encoding: 'utf8', mode: 0o755 });
  await writeFile(join(stageDir, 'bin', 'dda'), WRAPPER.replace(/\r\n/gu, '\n'), { mode: 0o755 });
  await writeFile(join(stageDir, 'bin', 'dda.cmd'), CMD_WRAPPER, { mode: 0o755 });
  await writeFile(join(stageDir, 'package.json'), `${JSON.stringify({
    name: '@dda/cli-dist',
    version,
    private: true,
    type: 'module',
    description: 'Self-contained dda CLI bundle (linux-cli + runtime).',
    bin: { dda: 'bin/dda', hmcodex: 'bin/dda' },
    engines: { node: '>=24.0.0' }
  }, null, 2)}\n`);
  return {
    stageDir,
    version,
    entry: join(stageDir, 'linux-cli', 'bin', 'dda.mjs'),
    wrapper: join(stageDir, 'bin', 'dda'),
    cmdWrapper: join(stageDir, 'bin', 'dda.cmd')
  };
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const TAR_BLOCK_SIZE = 512;
const MAX_EXTENDED_HEADER_BYTES = 65536;

function readNullTerminatedUtf8(buf) {
  const end = buf.indexOf(0);
  return (end === -1 ? buf : buf.subarray(0, end)).toString('utf8');
}

function isAllZeroBlock(block) {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function parseTarSize(field) {
  if ((field[0] & 0x80) !== 0) {
    let value = 0n;
    for (let i = 0; i < field.length; i += 1) {
      const byte = i === 0 ? (field[i] & 0x7f) : field[i];
      value = (value << 8n) | BigInt(byte);
    }
    return Number(value);
  }
  const text = field.toString('ascii').replace(/\0.*$/u, '').trim();
  if (!text) return 0;
  return Number.parseInt(text, 8);
}

function extractPaxPath(buf) {
  let offset = 0;
  while (offset < buf.length) {
    const spaceIdx = buf.indexOf(0x20, offset);
    if (spaceIdx === -1) break;
    const len = Number(buf.subarray(offset, spaceIdx).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0 || offset + len > buf.length) break;
    const record = buf.subarray(spaceIdx + 1, offset + len - 1).toString('utf8');
    if (record.startsWith('path=')) return record.slice(5);
    offset += len;
  }
  return undefined;
}

function extractGnuLongPath(buf) {
  return readNullTerminatedUtf8(buf) || undefined;
}

function isExecutableTarEntry(entryPath) {
  const norm = String(entryPath ?? '').replace(/\\/g, '/').replace(/^\.\//u, '');
  if (norm === 'dda-cli/bin/dda' || norm === 'dda-cli/linux-cli/bin/dda.mjs') return true;
  if (norm.endsWith('.sh')) return true;
  if (/\/node_modules\/\.bin\/[^/]+$/u.test(norm) && !/\.(?:cmd|ps1|bat)$/iu.test(norm)) return true;
  return false;
}

function writeOctalModeAndChecksum(block, modeOctal) {
  block.write(modeOctal, 100, 8, 'ascii');
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) sum += block[i];
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
}

function createTarModeNormalizer() {
  let pending = Buffer.alloc(0);
  let remainingPayloadBlocks = 0;
  let extendedHeaderType = null;
  let extendedRemainingBytes = 0;
  let extendedChunks = [];
  let pendingExtendedPath;

  const processBlock = (rawBlock) => {
    const block = Buffer.from(rawBlock);
    if (remainingPayloadBlocks > 0) {
      if (extendedHeaderType) {
        const take = Math.min(TAR_BLOCK_SIZE, extendedRemainingBytes);
        if (take > 0) {
          extendedChunks.push(block.subarray(0, take));
          extendedRemainingBytes -= take;
        }
      }
      remainingPayloadBlocks -= 1;
      if (remainingPayloadBlocks === 0 && extendedHeaderType) {
        const payload = Buffer.concat(extendedChunks);
        const extracted = extendedHeaderType === 'x'
          ? extractPaxPath(payload)
          : extractGnuLongPath(payload);
        if (extracted) pendingExtendedPath = extracted;
        extendedHeaderType = null;
        extendedRemainingBytes = 0;
        extendedChunks = [];
      }
      return block;
    }

    if (isAllZeroBlock(block)) return block;

    const size = parseTarSize(block.subarray(124, 136));
    if (!Number.isFinite(size) || size < 0) return block;
    remainingPayloadBlocks = Math.ceil(size / TAR_BLOCK_SIZE);

    const typeflag = String.fromCharCode(block[156]);
    if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L' || typeflag === 'K') {
      if ((typeflag === 'x' || typeflag === 'L') && size <= MAX_EXTENDED_HEADER_BYTES) {
        extendedHeaderType = typeflag;
        extendedRemainingBytes = size;
        extendedChunks = [];
      }
      return block;
    }

    const name = readNullTerminatedUtf8(block.subarray(0, 100));
    const magic = block.subarray(257, 263).toString('ascii');
    const prefix = magic.startsWith('ustar') ? readNullTerminatedUtf8(block.subarray(345, 500)) : '';
    const ustarPath = prefix ? `${prefix}/${name}` : name;
    const entryPath = (pendingExtendedPath ?? ustarPath).replace(/^\.\//u, '');
    pendingExtendedPath = undefined;

    if (typeflag === '5') {
      writeOctalModeAndChecksum(block, '0000755\0');
    } else if (typeflag === '0' || block[156] === 0) {
      writeOctalModeAndChecksum(block, isExecutableTarEntry(entryPath) ? '0000755\0' : '0000644\0');
    }
    return block;
  };

  return new Transform({
    transform(chunk, _encoding, callback) {
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      while (offset + TAR_BLOCK_SIZE <= pending.length) {
        const block = pending.subarray(offset, offset + TAR_BLOCK_SIZE);
        this.push(processBlock(block));
        offset += TAR_BLOCK_SIZE;
      }
      pending = offset > 0 ? pending.subarray(offset) : pending;
      callback();
    },
    flush(callback) {
      if (pending.length > 0) {
        this.push(pending);
        pending = Buffer.alloc(0);
      }
      callback();
    }
  });
}

// Produce dist/dda-cli-<version>.tar.gz. Returns { tarball, version, bytes, sha256 }.
export async function buildTarball({ outDir = join(LINUX_CLI_ROOT, 'dist') } = {}) {
  const staging = await mkdtemp(join(tmpdir(), 'dda-pack-'));
  const stageDir = join(staging, 'dda-cli');
  try {
    const { version } = await stageArtifact({ stageDir });
    await mkdir(outDir, { recursive: true });
    const tarball = join(outDir, `dda-cli-${version}.tar.gz`);
    const tar = spawn('tar', ['-cf', '-', '-C', staging, 'dda-cli'], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderrText = '';
    tar.stderr.on('data', (chunk) => { stderrText += String(chunk); });
    const tarClosed = new Promise((resolveExit, rejectExit) => {
      tar.once('error', rejectExit);
      tar.once('close', (code, signal) => {
        if (code === 0) resolveExit();
        else rejectExit(new Error(`tar exited with code=${code} signal=${signal}: ${stderrText.trim()}`));
      });
    });
    await Promise.all([
      pipeline(tar.stdout, createTarModeNormalizer(), createGzip(), createWriteStream(tarball)),
      tarClosed
    ]);
    const info = await stat(tarball);
    return { tarball, version, bytes: info.size, sha256: await sha256(tarball) };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const result = await buildTarball();
  process.stdout.write(`${JSON.stringify({
    ok: true,
    tarball: result.tarball,
    version: result.version,
    bytes: result.bytes,
    sha256: result.sha256
  }, null, 2)}\n`);
}
