import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';

// Enforce the bound when limit > 0, even if a picker-supplied file changes after stat.
// Pass limit <= 0 for unbounded reads.
export async function readBoundedFile(fd: number, limit: number): Promise<Uint8Array> {
  const stat = await fs.stat(fd);
  if (!stat.isFile()) { throw new Error('项目文件类型无效'); }
  if (limit > 0 && stat.size > limit) { throw new Error('请选择不超过 ' + (limit / 1024) + ' KiB 的文件'); }
  const blocks: Uint8Array[] = [];
  let size = 0;
  while (limit <= 0 || size <= limit) {
    const chunkSize = limit > 0 ? Math.min(64 * 1024, limit + 1 - size) : 64 * 1024;
    const block = new ArrayBuffer(chunkSize);
    const length = await fs.read(fd, block);
    if (length === 0) { break; }
    blocks.push(new Uint8Array(block, 0, length));
    size += length;
  }
  if (limit > 0 && size > limit) { throw new Error('文件超过 ' + (limit / 1024) + ' KiB'); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const block of blocks) {
    bytes.set(block, offset);
    offset += block.length;
  }
  return bytes;
}

async function writeBytes(fd: number, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const chunk = bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + bytes.byteLength);
    const written = await fs.write(fd, chunk);
    if (written <= 0) {
      throw new Error('文件写入未完成');
    }
    offset += written;
  }
  await fs.fsync(fd);
}

export function encodeUtf8(text: string): Uint8Array {
  if (!text) {
    return new Uint8Array(0);
  }
  const encoded = util.TextEncoder.create().encodeInto(text);
  return encoded ?? new Uint8Array(0);
}

export async function writeUtf8(fd: number, text: string): Promise<void> {
  await writeBytes(fd, encodeUtf8(text));
}

// The caller chooses create-only publication or replacement. The temporary
// file and destination are in the same application-private filesystem.
export async function publishText(stagingDir: string, destination: string, text: string,
  replace: boolean): Promise<void> {
  await publishBytes(stagingDir, destination, encodeUtf8(text), replace);
}

export async function publishBytes(stagingDir: string, destination: string, bytes: Uint8Array,
  replace: boolean): Promise<void> {
  const stage = stagingDir + '/.pending-' + util.generateRandomUUID();
  const file = await fs.open(stage, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.NOFOLLOW);
  let published = false;
  try {
    try {
      await writeBytes(file.fd, bytes);
    } finally {
      await fs.close(file);
    }
    if (replace) {
      await fs.rename(stage, destination);
    } else {
      await fs.moveFile(stage, destination, 1);
    }
    published = true;
  } finally {
    if (!published) {
      try {
        await fs.unlink(stage);
      } catch (_) {
        // Never mask the original publication error (e.g. 13900015 EEXIST).
      }
    }
  }
}

export async function cleanupStalePendingFiles(directory: string, maxAgeMs: number = 60000): Promise<number> {
  let removed = 0;
  try {
    const names = await fs.listFile(directory);
    const cutoff = Date.now() - Math.max(0, maxAgeMs);
    for (const name of names) {
      if (!name.startsWith('.pending-')) { continue; }
      const fullPath = directory + '/' + name;
      try {
        const stat = await fs.lstat(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) { continue; }
        const rawMtime: number = Number(stat.mtime);
        const mtimeMs: number = Number.isFinite(rawMtime) ? (rawMtime > 1e12 ? rawMtime : rawMtime * 1000) : 0;
        if (maxAgeMs <= 0 || (mtimeMs > 0 && mtimeMs <= cutoff)) {
          await fs.unlink(fullPath);
          removed++;
        }
      } catch (_) {
        // Best-effort cleanup of orphaned staging files.
      }
    }
  } catch (_) {
    // Directory may not exist yet.
  }
  return removed;
}
