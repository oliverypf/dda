import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { isSensitiveWorkspacePath } from '@dda/workbench-shared';
import { encodeUtf8 } from './LocalFileIO';
import { LocalWorkspace } from './LocalWorkspace';
import { LocalRunReceipt } from './LocalRunJournal';

export interface ConcurrentConflictCheck {
  ok: boolean;
  conflictPath?: string;
  message?: string;
}

export interface DeliverableVerificationResult {
  ok: boolean;
  missingPaths: string[];
  message: string;
}

function toHex(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const h = bytes[i].toString(16);
    out.push(h.length === 1 ? '0' + h : h);
  }
  return out.join('');
}

async function digestText(content: string): Promise<string> {
  const md = cryptoFramework.createMd('SHA256');
  await md.update({ data: encodeUtf8(content) });
  const result = await md.digest();
  return toHex(result.data).slice(0, 24);
}

export class LocalConcurrentLedger {
  private readonly readDigests: Map<string, Map<string, string>> = new Map<string, Map<string, string>>();
  private readonly lastWriterByPath: Map<string, string> = new Map<string, string>();
  private readonly baselineSnapshots: Map<string, string> = new Map<string, string>();

  async recordRead(runId: string, path: string, content: string): Promise<void> {
    let map = this.readDigests.get(runId);
    if (!map) {
      map = new Map<string, string>();
      this.readDigests.set(runId, map);
    }
    const norm = path.startsWith('/') ? path : '/' + path;
    map.set(norm, await digestText(content));
    const snapKey = runId + '::' + norm;
    if (!this.baselineSnapshots.has(snapKey) && content.length <= 65536) {
      this.baselineSnapshots.set(snapKey, content);
    }
  }

  getBaselineSnapshot(runId: string, path: string): string | undefined {
    const norm = path.startsWith('/') ? path : '/' + path;
    return this.baselineSnapshots.get(runId + '::' + norm);
  }

  async checkBeforeWrite(runId: string, path: string, currentDiskContent: string | undefined): Promise<ConcurrentConflictCheck> {
    const norm = path.startsWith('/') ? path : '/' + path;
    const prevWriter = this.lastWriterByPath.get(norm);
    const map = this.readDigests.get(runId);
    const recorded = map?.get(norm);
    if (recorded && currentDiskContent !== undefined) {
      const nowDigest = await digestText(currentDiskContent);
      if (nowDigest !== recorded && prevWriter && prevWriter !== runId) {
        return {
          ok: false,
          conflictPath: norm,
          message: 'CONCURRENT_WORKSPACE_CONFLICT: 文件 ' + norm + ' 已被并行任务（' + prevWriter +
            '）修改。请先重新 read_file 后再应用变更，避免覆盖他人结果。'
        };
      }
    }
    return { ok: true };
  }

  recordWrite(runId: string, path: string, newContent: string): void {
    const norm = path.startsWith('/') ? path : '/' + path;
    this.lastWriterByPath.set(norm, runId);
    let map = this.readDigests.get(runId);
    if (!map) {
      map = new Map<string, string>();
      this.readDigests.set(runId, map);
    }
    digestText(newContent).then((d: string) => {
      map?.set(norm, d);
    }).catch(() => {});
  }

  clearRun(runId: string): void {
    this.readDigests.delete(runId);
    const prefix = runId + '::';
    const removeKeys: string[] = [];
    this.baselineSnapshots.forEach((_v: string, k: string) => {
      if (k.indexOf(prefix) === 0) { removeKeys.push(k); }
    });
    for (let i = 0; i < removeKeys.length; i += 1) {
      this.baselineSnapshots.delete(removeKeys[i]);
    }
  }
}

export function shouldTaintFromRead(path: string, content: string): boolean {
  if (isSensitiveWorkspacePath(path)) {
    return true;
  }
  if (/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/.test(content)) {
    return true;
  }
  return false;
}

export async function verifyRunDeliverables(workspace: LocalWorkspace,
  receipts: LocalRunReceipt[]): Promise<DeliverableVerificationResult> {
  const missing: string[] = [];
  const checked = new Set<string>();
  const deliverableTools: string[] = ['presentation_build', 'drama_build'];
  for (let i = 0; i < receipts.length; i += 1) {
    const rec = receipts[i];
    if (rec.status !== 'ok' || deliverableTools.indexOf(rec.tool) < 0) { continue; }
    const path = (rec.path ?? '').trim();
    if (!path || path === '/' || checked.has(path)) { continue; }
    checked.add(path);
    try {
      const stat = await workspace.stat(path);
      if (!stat.isFile || stat.size <= 0) {
        missing.push(path);
      }
    } catch (_) {
      missing.push(path);
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      missingPaths: missing,
      message: '交付物校验未通过，以下产物缺失或为空：' + missing.join('、')
    };
  }
  return { ok: true, missingPaths: [], message: '' };
}
