import { fileIo as fs } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { storageStatusLabel } from '@dda/workbench-shared';

export const WORKBENCH_STORAGE_QUOTA_BYTES: number = 256 * 1024 * 1024;

export interface WorkbenchStorageSummary {
  usedBytes: number;
  maxBytes: number;
  percent: number;
  statusLabel: string;
  fileCount: number;
}

export interface StaleCleanupResult {
  archivedTasks: number;
  removedOrphanImages: number;
  freedBytes: number;
}

async function scanDirectoryBytes(dirPath: string, depth: number, counter: number[]): Promise<number> {
  if (depth > 8) { return 0; }
  let total = 0;
  let names: string[];
  try {
    names = await fs.listFile(dirPath);
  } catch (err) {
    if ((err as BusinessError).code === 13900002) { return 0; }
    return 0;
  }
  for (const name of names) {
    const full = dirPath + '/' + name;
    try {
      const stat = await fs.lstat(full);
      if (stat.isDirectory()) {
        total += await scanDirectoryBytes(full, depth + 1, counter);
      } else if (stat.isFile()) {
        counter[0] = counter[0] + 1;
        total += stat.size;
      }
    } catch (_) {
      // Ignore transient files during scan.
    }
  }
  return total;
}

export async function calculateWorkbenchStorage(filesDir: string): Promise<WorkbenchStorageSummary> {
  const counter: number[] = [0];
  const usedBytes = await scanDirectoryBytes(filesDir, 0, counter);
  const ratio = Math.min(1, usedBytes / WORKBENCH_STORAGE_QUOTA_BYTES);
  const percent = Math.min(100, Math.round(ratio * 100));
  return {
    usedBytes: usedBytes,
    maxBytes: WORKBENCH_STORAGE_QUOTA_BYTES,
    percent: percent,
    statusLabel: storageStatusLabel(ratio),
    fileCount: counter[0]
  };
}

export async function cleanupOrphanImages(filesDir: string, referencedImageIds: Set<string>): Promise<StaleCleanupResult> {
  const dir = filesDir + '/chat-images';
  let removed = 0;
  let freed = 0;
  let names: string[];
  try {
    names = await fs.listFile(dir);
  } catch (_) {
    return { archivedTasks: 0, removedOrphanImages: 0, freedBytes: 0 };
  }
  for (const name of names) {
    if (referencedImageIds.has(name)) { continue; }
    const full = dir + '/' + name;
    try {
      const stat = await fs.lstat(full);
      if (stat.isFile()) {
        await fs.unlink(full);
        removed++;
        freed += stat.size;
      }
    } catch (_) {
      // Ignore file removal failure.
    }
  }
  return { archivedTasks: 0, removedOrphanImages: removed, freedBytes: freed };
}
