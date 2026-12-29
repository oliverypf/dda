import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { fileIo as fs, fileShare, fileUri, picker } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { WorkspaceEntry } from '../models/CodexTypes';
import { cleanupStalePendingFiles, encodeUtf8, publishBytes, publishText, readBoundedFile, writeUtf8 } from './LocalFileIO';
import { isUsingPublicDataRoot, resolveDataRoot } from './LocalDataRoot';

const MAX_WALK_DEPTH: number = 16;
const MAX_WALK_DIRS: number = 1024;
const MAX_SEARCH_FILES: number = 400;
const MAX_SEARCH_LINE_CHARS: number = 240;
const MAX_WORKSPACE_TEXT_BYTES: number = 2 * 1024 * 1024;
const MAX_BRIDGE_DISCOVERY_BYTES: number = 64 * 1024;

export interface WorkspaceSearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface WorkspaceSearchResult {
  matches: WorkspaceSearchMatch[];
  truncated: boolean;
  filesScanned: number;
}

export interface WorkspaceLineRange {
  path: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  content: string;
}

export interface SelectedFolder {
  uri: string;
  path: string;
  name: string;
}

export interface FolderImportResult {
  imported: number;
  skipped: number;
}

export interface SavedGitRemote {
  repoUrl: string;
  branch: string;
}

export interface WorkspaceStat {
  path: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  size: number;
  mtime: number;
}

const IGNORED_IMPORT_DIRS: string[] = ['.git', 'node_modules', 'oh_modules', '.hvigor', '.idea', 'build', 'dist'];
const GIT_METADATA_FILES: string[] = ['config', 'HEAD'];

function supportsFolderAuthorization(): boolean {
  try {
    return canIUse('SystemCapability.FileManagement.AppFileService.FolderAuthorization');
  } catch (_) {
    return false;
  }
}

async function persistFolderPermission(uri: string): Promise<void> {
  if (!uri || !supportsFolderAuthorization()) {
    return;
  }
  const rwPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE
  };
  try {
    await fileShare.persistPermission([rwPolicy]);
    return;
  } catch (_) {
    // Fall back to read-only persistence if write mode is not granted by the picker.
  }
  const roPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE
  };
  try {
    await fileShare.persistPermission([roPolicy]);
  } catch (_) {
    // Best-effort persistence; temporary grant still works in the current session.
  }
}

async function activateFolderPermission(uri: string): Promise<void> {
  if (!uri || !supportsFolderAuthorization()) {
    return;
  }
  const rwPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE
  };
  try {
    await fileShare.activatePermission([rwPolicy]);
    return;
  } catch (_) {
    // Fall back to read-only activation.
  }
  const roPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE
  };
  try {
    await fileShare.activatePermission([roPolicy]);
  } catch (_) {
    // Best-effort activation; caller will verify direct directory readability.
  }
}

function publicDirectoryPermissionForPath(sourcePath: string): Permissions | undefined {
  const normalized = sourcePath.trim().replace(/\/+$/, '');
  if (/\/Documents(?:\/|$)/.test(normalized)) {
    return 'ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY';
  }
  if (/\/Download(?:\/|$)/.test(normalized)) {
    return 'ohos.permission.READ_WRITE_DOWNLOAD_DIRECTORY';
  }
  if (/\/Desktop(?:\/|$)/.test(normalized)) {
    return 'ohos.permission.READ_WRITE_DESKTOP_DIRECTORY';
  }
  return undefined;
}

async function requestPublicDirectoryPermission(context: common.UIAbilityContext, sourcePath: string): Promise<boolean> {
  const permission = publicDirectoryPermissionForPath(sourcePath);
  if (!permission || !context) {
    return false;
  }
  try {
    const manager = abilityAccessCtrl.createAtManager();
    const result = await manager.requestPermissionsFromUser(context, [permission]);
    return Array.isArray(result.authResults) && result.authResults.length > 0 && result.authResults[0] === 0;
  } catch (_) {
    return false;
  }
}

async function canReadExternalDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(dirPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return false;
    }
    await fs.listFile(dirPath);
    return true;
  } catch (_) {
    return false;
  }
}

export async function reauthorizeDirectoryAccess(
  context: common.UIAbilityContext,
  sourcePath: string
): Promise<boolean> {
  const normalized = sourcePath.trim().replace(/\/+$/, '');
  if (!normalized) {
    return false;
  }
  if (await canReadExternalDirectory(normalized)) {
    return true;
  }
  const permission = publicDirectoryPermissionForPath(normalized);
  if (!permission || !context) {
    return false;
  }
  const granted = await requestPublicDirectoryPermission(context, normalized);
  if (granted && await canReadExternalDirectory(normalized)) {
    return true;
  }
  try {
    const manager = abilityAccessCtrl.createAtManager();
    const settingResults = await manager.requestPermissionOnSetting(context, [permission]);
    if (Array.isArray(settingResults) && settingResults.length > 0 && settingResults[0] === 0) {
      return await canReadExternalDirectory(normalized);
    }
  } catch (_) {
    // Setting dialog may be unsupported on some devices; caller will fall back to folder picker.
  }
  return await canReadExternalDirectory(normalized);
}

export async function pickLocalFolder(context: common.UIAbilityContext): Promise<SelectedFolder | undefined> {
  if (!canIUse('SystemCapability.FileManagement.UserFileService.FolderSelection')) {
    throw new Error('当前设备不支持选择系统文件夹，请直接输入项目名称创建后导入文件');
  }
  const view = new picker.DocumentViewPicker(context);
  const options = new picker.DocumentSelectOptions();
  options.selectMode = picker.DocumentSelectMode.FOLDER;
  options.maxSelectNumber = 1;
  const uris = await view.select(options);
  if (!uris.length) { return undefined; }
  const uri = uris[0];
  await persistFolderPermission(uri);
  const parsed = new fileUri.FileUri(uri);
  const path = parsed.path || uri;
  const rawName = parsed.name || path.substring(path.lastIndexOf('/') + 1);
  return {
    uri: uri,
    path: path,
    name: rawName || '新项目'
  };
}

export function isRestrictedWorkspaceSegment(part: string): boolean {
  const lower = part.toLowerCase();
  if (lower === '.git' || lower === '.dda-bridge.json' || lower === '.dda-bridge.log' || lower.startsWith('.dda-bridge')) {
    return true;
  }
  if (lower === '.env' || lower.startsWith('.env.')) {
    return true;
  }
  if (lower === 'id_rsa' || lower === 'id_ed25519' || lower.endsWith('.pem') || lower.endsWith('.key')) {
    return true;
  }
  return false;
}

export function workspaceParts(path: string): string[] {
  if (path === '/') { return []; }
  if (!path.startsWith('/') || path.length > 4096 || /[\\\u0000-\u001F\u007F]/.test(path)) {
    throw new Error('请输入项目内的绝对路径');
  }
  const parts = path.slice(1).split('/');
  if (parts.some((part: string) => !part || part === '.' || part === '..' || part.startsWith('.pending-'))) {
    throw new Error('项目路径包含无效名称');
  }
  if (parts.some((part: string) => isRestrictedWorkspaceSegment(part))) {
    throw new Error('出于安全限制，不允许访问敏感或内部路径');
  }
  return parts;
}

function validateText(text: string): void {
  if (/[\u0000-\u0008\u000B\u000E-\u001F\u007F]/.test(text)) {
    throw new Error('仅支持 UTF-8 文本文件');
  }
}

async function readDocument(fd: number): Promise<string> {
  const bytes = await readBoundedFile(fd, MAX_WORKSPACE_TEXT_BYTES);
  const text = util.TextDecoder.create('utf-8', { fatal: true, ignoreBOM: true }).decodeToString(bytes);
  validateText(text);
  return text;
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await fs.open(path, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW);
  try {
    await fs.fsync(directory.fd);
  } finally {
    await fs.close(directory);
  }
}

async function syncDirectoryBestEffort(path: string, allowIgnore: boolean): Promise<void> {
  if (!allowIgnore) {
    await syncDirectory(path);
    return;
  }
  try {
    await syncDirectory(path);
  } catch (_) {
    // External user-storage filesystems may reject directory fsync.
  }
}

async function ensureDirectory(path: string, create: boolean): Promise<void> {
  if (create) {
    try {
      await fs.mkdir(path);
      await syncDirectoryBestEffort(path.substring(0, path.lastIndexOf('/')), isUsingPublicDataRoot());
    } catch (err) {
      if ((err as BusinessError).code !== 13900015) { throw err as Error; }
    }
  }
  const stat = await fs.lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) { throw new Error('无效的项目目录'); }
}

export class LocalWorkspace {
  private readonly context: common.UIAbilityContext;
  readonly projectId: string;
  readonly sourcePath: string;
  readonly sourceUri: string;
  private readonly sandboxRoot: string;
  private root: string;
  private externalRootActive: boolean = false;
  // All project writes pass through this queue, including writes from another
  // view of the same project. Model text is compared again while holding it.
  private static writes: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext, projectId: string = 'default', sourcePath: string = '', sourceUri: string = '') {
    if (projectId !== 'default' && !/^p-\d+$/.test(projectId)) { throw new Error('无效的项目标识'); }
    this.context = context;
    this.projectId = projectId;
    this.sourcePath = sourcePath.trim().replace(/\/+$/, '');
    this.sourceUri = sourceUri.trim();
    const dataRoot = resolveDataRoot(context);
    this.sandboxRoot = dataRoot + (projectId === 'default' ? '/workspace' : '/projects/' + projectId);
    this.root = this.sandboxRoot;
  }

  private dataRoot(): string {
    return resolveDataRoot(this.context);
  }

  isExternalRoot(): boolean {
    return this.externalRootActive;
  }

  activeRoot(): string {
    return this.root;
  }

  async initialize(): Promise<void> {
    if (this.projectId !== 'default') { await ensureDirectory(this.dataRoot() + '/projects', true); }
    await ensureDirectory(this.sandboxRoot, true);
    await cleanupStalePendingFiles(this.sandboxRoot);
    this.root = this.sandboxRoot;
    this.externalRootActive = false;
    if (this.sourcePath) {
      let uri = this.sourceUri;
      if (!uri) {
        try {
          uri = fileUri.getUriFromPath(this.sourcePath);
        } catch (_) {
          uri = '';
        }
      }
      if (uri) { await activateFolderPermission(uri); }
      let accessible = await canReadExternalDirectory(this.sourcePath);
      if (!accessible) {
        const granted = await requestPublicDirectoryPermission(this.context, this.sourcePath);
        if (granted) {
          accessible = await canReadExternalDirectory(this.sourcePath);
        }
      }
      if (accessible) {
        this.root = this.sourcePath;
        this.externalRootActive = true;
        await cleanupStalePendingFiles(this.sourcePath);
      } else {
        this.root = this.sandboxRoot;
        this.externalRootActive = false;
      }
    }
  }

  // Journal files are siblings of the project roots, outside every virtual
  // path passed to the file tools. Callers cannot choose a physical path.
  private checkpointFile(threadId: string): string {
    if (!/^[A-Za-z0-9_-]{1,144}$/.test(threadId)) { throw new Error('断点的会话标识无效'); }
    return this.dataRoot() + '/checkpoint.' + this.projectId + '.' + threadId + '.json';
  }

  async readCheckpoint(threadId: string): Promise<string | undefined> {
    const path = this.checkpointFile(threadId);
    try {
      const stat = await fs.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) {
        throw new Error('断点文件无效或过大');
      }
      const file = await fs.open(path, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        const data = await readBoundedFile(file.fd, 2 * 1024 * 1024);
        return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data);
      } finally {
        await fs.close(file);
      }
    } catch (err) {
      if ((err as BusinessError).code === 13900002) { return undefined; }
      throw err as Error;
    }
  }

  async writeCheckpoint(threadId: string, text: string): Promise<void> {
    if (encodeUtf8(text).length > 2 * 1024 * 1024) {
      throw new Error('任务断点超过大小上限');
    }
    const rootDir = this.dataRoot();
    await publishText(rootDir, this.checkpointFile(threadId), text, true);
    // Persist the rename before an approved project write can begin.
    await syncDirectoryBestEffort(rootDir, isUsingPublicDataRoot());
  }

  private gitRemoteFile(): string {
    return this.dataRoot() + '/git-remote.' + this.projectId + '.json';
  }

  async readSavedGitRemote(): Promise<SavedGitRemote | undefined> {
    const path = this.gitRemoteFile();
    try {
      const stat = await fs.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) {
        return undefined;
      }
      const file = await fs.open(path, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        const data = await readBoundedFile(file.fd, 16 * 1024);
        const text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data);
        const parsed = JSON.parse(text) as SavedGitRemote;
        if (parsed && typeof parsed.repoUrl === 'string' && parsed.repoUrl.trim()) {
          return {
            repoUrl: parsed.repoUrl.trim(),
            branch: typeof parsed.branch === 'string' ? parsed.branch.trim() : ''
          };
        }
      } finally {
        await fs.close(file);
      }
    } catch (_) {
      return undefined;
    }
    return undefined;
  }

  async saveGitRemote(repoUrl: string, branch: string): Promise<void> {
    const cleanUrl = repoUrl.trim();
    if (!cleanUrl) { return; }
    const payload: SavedGitRemote = { repoUrl: cleanUrl, branch: branch.trim() };
    try {
      const rootDir = this.dataRoot();
      await publishText(rootDir, this.gitRemoteFile(), JSON.stringify(payload), true);
      await syncDirectoryBestEffort(rootDir, isUsingPublicDataRoot());
    } catch (_) {
      // Best-effort metadata cache; never fail sync on cache write error.
    }
  }

  async readSourceGitFile(name: string): Promise<string | undefined> {
    if (!this.sourcePath || !GIT_METADATA_FILES.includes(name)) {
      return undefined;
    }
    const target = this.sourcePath + '/.git/' + name;
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        return undefined;
      }
      const file = await fs.open(target, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        return await readDocument(file.fd);
      } finally {
        await fs.close(file);
      }
    } catch (_) {
      return undefined;
    }
  }

  // Host-only internal reader for .dda-bridge.json discovery metadata.
  // Never exposed to model-callable workspace tools.
  async readBridgeDiscoveryFile(): Promise<string | undefined> {
    const target = this.root + '/.dda-bridge.json';
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BRIDGE_DISCOVERY_BYTES) {
        return undefined;
      }
      const file = await fs.open(target, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
      try {
        const data = await readBoundedFile(file.fd, MAX_BRIDGE_DISCOVERY_BYTES);
        return util.TextDecoder.create('utf-8', { fatal: true, ignoreBOM: true }).decodeToString(data);
      } finally {
        await fs.close(file);
      }
    } catch (_) {
      return undefined;
    }
  }

  // Host-only internal reader for .git/config and .git/HEAD metadata used by
  // built-in read-only git status/branch/remote commands and sync_repo.
  async readWorkspaceGitMetadata(name: string): Promise<string | undefined> {
    if (!GIT_METADATA_FILES.includes(name)) {
      return undefined;
    }
    const target = this.root + '/.git/' + name;
    try {
      const stat = await fs.lstat(target);
      if (stat.isFile() && !stat.isSymbolicLink()) {
        const file = await fs.open(target, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
        try {
          return await readDocument(file.fd);
        } finally {
          await fs.close(file);
        }
      }
    } catch (_) {
      // Fall through to sourcePath metadata if available.
    }
    return await this.readSourceGitFile(name);
  }

  // Host-only internal writer for preserving .git/config and .git/HEAD during folder import.
  async writeWorkspaceGitMetadata(name: string, text: string): Promise<void> {
    if (!GIT_METADATA_FILES.includes(name)) {
      throw new Error('不支持的 Git 元数据文件');
    }
    validateText(text);
    await this.write(async () => {
      const gitDir = this.root + '/.git';
      await ensureDirectory(gitDir, true);
      const target = gitDir + '/' + name;
      await publishText(gitDir, target, text, true);
      await this.syncWorkspaceDirectory(gitDir);
    });
  }

  private async syncWorkspaceDirectory(path: string): Promise<void> {
    await syncDirectoryBestEffort(path, this.externalRootActive || isUsingPublicDataRoot());
  }

  private async directory(parts: string[], create: boolean = false): Promise<string> {
    let path = this.root;
    await ensureDirectory(path, false);
    for (const name of parts) {
      path += '/' + name;
      await ensureDirectory(path, create);
    }
    return path;
  }

  async list(path: string): Promise<WorkspaceEntry[]> {
    const directory = await this.directory(workspaceParts(path));
    const result: WorkspaceEntry[] = [];
    const names = await fs.listFile(directory);
    for (const name of names) {
      if (name.startsWith('.pending-') || isRestrictedWorkspaceSegment(name)) { continue; }
      try {
        const stat = await fs.lstat(directory + '/' + name);
        if (stat.isFile() || stat.isDirectory()) {
          result.push({
            path: (path === '/' ? '/' : path + '/') + name, fileName: name,
            isDirectory: stat.isDirectory(), isFile: stat.isFile()
          });
        }
      } catch (_) {
        continue;
      }
    }
    return result.sort((a: WorkspaceEntry, b: WorkspaceEntry) =>
      a.isDirectory === b.isDirectory ? a.fileName.localeCompare(b.fileName) : a.isDirectory ? -1 : 1);
  }

  private async filePath(path: string, createParents: boolean = false): Promise<string> {
    const parts = workspaceParts(path);
    const name = parts.pop();
    if (!name) { throw new Error('请指定文件名'); }
    return await this.directory(parts, createParents) + '/' + name;
  }

  async stat(path: string): Promise<WorkspaceStat> {
    const parts = workspaceParts(path);
    const target = parts.length === 0 ? await this.directory([], false) : await this.filePath(path);
    const info = await fs.lstat(target);
    const rawMtime = Number(info.mtime);
    return {
      path: path,
      isFile: info.isFile(),
      isDirectory: info.isDirectory(),
      isSymbolicLink: info.isSymbolicLink(),
      size: Number(info.size) || 0,
      mtime: Number.isFinite(rawMtime) ? rawMtime : 0
    };
  }

  async read(path: string, confirmPublication: boolean = false): Promise<string> {
    const target = await this.filePath(path);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) { throw new Error('项目文件类型无效'); }
    const file = await fs.open(target, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
    try {
      const value = await readDocument(file.fd);
      // Recovery can catch a rename before the original writer syncs its directory.
      if (confirmPublication) { await syncDirectory(target.substring(0, target.lastIndexOf('/'))); }
      return value;
    } finally {
      await fs.close(file);
    }
  }

  private write(action: () => Promise<void>): Promise<void> {
    const pending = LocalWorkspace.writes.then(action);
    LocalWorkspace.writes = pending.catch(() => {});
    return pending;
  }

  createDirectory(path: string): Promise<void> {
    return this.write(async () => {
      const parts = workspaceParts(path);
      if (!parts.length) { return; }
      const target = await this.directory(parts, true);
      await this.syncWorkspaceDirectory(target);
    });
  }

  createFile(path: string, content: string): Promise<void> {
    return this.write(async () => {
      validateText(content);
      const target = await this.filePath(path, true);
      const directory = target.slice(0, target.lastIndexOf('/'));
      await publishText(directory, target, content, false);
      await this.syncWorkspaceDirectory(directory);
    });
  }

  replaceFile(path: string, expected: string, replacement: string): Promise<void> {
    return this.write(async () => {
      validateText(replacement);
      if (await this.read(path) !== expected) { throw new Error('文件已变化，请重新读取并核对修改'); }
      const target = await this.filePath(path);
      const directory = target.slice(0, target.lastIndexOf('/'));
      await publishText(directory, target, replacement, true);
      await this.syncWorkspaceDirectory(directory);
    });
  }

  deleteFile(path: string): Promise<void> {
    return this.write(async () => {
      const target = await this.filePath(path);
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink()) { throw new Error('只能删除项目内的普通文件'); }
      await fs.unlink(target);
      await this.syncWorkspaceDirectory(target.slice(0, target.lastIndexOf('/')));
    });
  }

  renameFile(fromPath: string, toPath: string): Promise<void> {
    return this.write(async () => {
      if (fromPath === toPath) { throw new Error('目标路径不能与原路径相同'); }
      const source = await this.filePath(fromPath);
      const stat = await fs.lstat(source);
      if (!stat.isFile() || stat.isSymbolicLink()) { throw new Error('只能重命名项目内的普通文件'); }
      const destination = await this.filePath(toPath, true);
      await fs.moveFile(source, destination, 1);
      await this.syncWorkspaceDirectory(source.slice(0, source.lastIndexOf('/')));
      const destDir = destination.slice(0, destination.lastIndexOf('/'));
      if (destDir !== source.slice(0, source.lastIndexOf('/'))) { await this.syncWorkspaceDirectory(destDir); }
    });
  }

  async readRange(path: string, startLine: number = 1, endLine?: number): Promise<WorkspaceLineRange> {
    if (!Number.isSafeInteger(startLine) || startLine < 1) {
      throw new Error('起始行号必须是正整数');
    }
    const text = await this.read(path);
    const lines = text.split('\n');
    const totalLines = lines.length;
    const requestedEnd = endLine === undefined ? Math.min(totalLines, startLine + 199) : endLine;
    if (!Number.isSafeInteger(requestedEnd) || requestedEnd < startLine) {
      throw new Error('结束行号不能小于起始行号');
    }
    const boundedEnd = Math.min(totalLines, Math.min(requestedEnd, startLine + 399));
    const slice = startLine > totalLines ? [] : lines.slice(startLine - 1, boundedEnd);
    return {
      path: path,
      startLine: startLine,
      endLine: slice.length ? startLine + slice.length - 1 : startLine - 1,
      totalLines: totalLines,
      content: slice.join('\n')
    };
  }

  async findFiles(path: string = '/', pattern: string = '', maxEntries: number = 200): Promise<string[]> {
    const limit = Math.max(1, Math.min(maxEntries, 500));
    const needle = pattern.trim().toLowerCase();
    const results: string[] = [];
    const queue: Array<[string, number]> = [[path, 0]];
    let visitedDirs = 0;
    while (queue.length > 0 && results.length < limit && visitedDirs < MAX_WALK_DIRS) {
      const next = queue.shift();
      if (!next) { break; }
      const current = next[0];
      const depth = next[1];
      visitedDirs++;
      const entries = await this.list(current);
      for (const entry of entries) {
        if (entry.isDirectory) {
          if (depth < MAX_WALK_DEPTH && !IGNORED_IMPORT_DIRS.includes(entry.fileName)) {
            queue.push([entry.path, depth + 1]);
          }
        } else if (entry.isFile) {
          if (!needle || entry.path.toLowerCase().includes(needle)) {
            results.push(entry.path);
            if (results.length >= limit) { break; }
          }
        }
      }
    }
    return results;
  }

  async search(query: string, path: string = '/', maxMatches: number = 50): Promise<WorkspaceSearchResult> {
    if (typeof query !== 'string' || !query.trim() || query.length > 512 || /[\u0000-\u001F\u007F]/.test(query)) {
      throw new Error('请输入有效的搜索关键词');
    }
    const limit = Math.max(1, Math.min(maxMatches, 200));
    const needle = query.toLowerCase();
    let files: string[];
    let truncated = false;
    try {
      const target = await this.filePath(path);
      const info = await fs.lstat(target);
      if (info.isFile() && !info.isSymbolicLink()) {
        files = [path];
      } else {
        files = await this.findFiles(path, '', MAX_SEARCH_FILES + 1);
      }
    } catch (_) {
      files = await this.findFiles(path, '', MAX_SEARCH_FILES + 1);
    }
    if (files.length > MAX_SEARCH_FILES) {
      files = files.slice(0, MAX_SEARCH_FILES);
      truncated = true;
    }
    const matches: WorkspaceSearchMatch[] = [];
    let filesScanned = 0;
    for (const file of files) {
      let text: string;
      try {
        text = await this.read(file);
      } catch (_) {
        continue;
      }
      filesScanned++;
      const lines = text.split('\n');
      for (let index = 0; index < lines.length; index++) {
        const rawLine = lines[index];
        if (rawLine.toLowerCase().includes(needle)) {
          const trimmed = rawLine.replace(/\r$/, '');
          matches.push({
            path: file,
            line: index + 1,
            text: trimmed.length > MAX_SEARCH_LINE_CHARS ? trimmed.slice(0, MAX_SEARCH_LINE_CHARS) + '…' : trimmed
          });
          if (matches.length >= limit) {
            truncated = true;
            return { matches: matches, truncated: truncated, filesScanned: filesScanned };
          }
        }
      }
    }
    return { matches: matches, truncated: truncated, filesScanned: filesScanned };
  }

  async importFiles(): Promise<number> {
    const view = new picker.DocumentViewPicker(this.context);
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 64;
    const uris = await view.select(options);
    let count = 0;
    for (const uri of uris) {
      const name = new fileUri.FileUri(uri).name;
      if (workspaceParts('/' + name).length !== 1) { throw new Error('无效的文档名称'); }
      try {
        const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
        let text: string;
        try {
          text = await readDocument(file.fd);
        } finally {
          await fs.close(file);
        }
        await this.createFile('/' + name, text);
        count++;
      } catch (err) {
        if ((err as BusinessError).code === 13900015) { continue; }
        throw new Error('已导入 ' + count + ' 个文档，读取 ' + name + ' 失败：' + (err as Error).message);
      }
    }
    return count;
  }

  async importFolder(folderPath: string, maxFiles: number = 2000): Promise<FolderImportResult> {
    const cleanRoot = folderPath.replace(/\/+$/, '');
    if (!cleanRoot) { throw new Error('无效的文件夹路径'); }
    let imported = 0;
    let skipped = 0;
    let visitedDirs = 0;
    const queue: Array<[string, string, number]> = [[cleanRoot, '', 0]];
    while (queue.length > 0 && imported < maxFiles && visitedDirs < MAX_WALK_DIRS) {
      const next = queue.shift();
      if (!next) { break; }
      const srcDir = next[0];
      const relPrefix = next[1];
      const depth = next[2];
      visitedDirs++;
      let names: string[];
      try {
        names = await fs.listFile(srcDir);
      } catch (_) {
        skipped++;
        continue;
      }
      names.sort();
      for (const name of names) {
        if (imported >= maxFiles) { break; }
        if (!name || name === '.' || name === '..' || name.startsWith('.pending-')) { continue; }
        const childSrc = srcDir + '/' + name;
        const childRel = relPrefix ? relPrefix + '/' + name : '/' + name;
        try {
          const stat = await fs.lstat(childSrc);
          if (stat.isSymbolicLink()) { skipped++; continue; }
          if (stat.isDirectory()) {
            if (IGNORED_IMPORT_DIRS.includes(name) || depth >= MAX_WALK_DEPTH) {
              skipped++;
              continue;
            }
            queue.push([childSrc, childRel, depth + 1]);
            continue;
          }
          if (!stat.isFile()) {
            skipped++;
            continue;
          }
          if (workspaceParts(childRel).length === 0) { skipped++; continue; }
          const file = await fs.open(childSrc, fs.OpenMode.READ_ONLY);
          let text: string;
          try {
            text = await readDocument(file.fd);
          } finally {
            await fs.close(file);
          }
          await this.createFile(childRel, text);
          imported++;
        } catch (err) {
          if ((err as BusinessError).code === 13900015) { continue; }
          skipped++;
        }
      }
    }
    // Preserve minimal Git remote/branch metadata so sync_repo can auto-detect
    // origin and current branch even when the workspace runs on a sandbox copy.
    for (const metaName of GIT_METADATA_FILES) {
      const srcMeta = cleanRoot + '/.git/' + metaName;
      try {
        const metaStat = await fs.lstat(srcMeta);
        if (!metaStat.isFile() || metaStat.isSymbolicLink()) { continue; }
        const file = await fs.open(srcMeta, fs.OpenMode.READ_ONLY);
        let text: string;
        try {
          text = await readDocument(file.fd);
        } finally {
          await fs.close(file);
        }
        await this.writeWorkspaceGitMetadata(metaName, text);
      } catch (_) {}
    }
    return { imported: imported, skipped: skipped };
  }

  async exportFile(path: string): Promise<boolean> {
    const content = await this.read(path);
    return this.exportText(path.substring(path.lastIndexOf('/') + 1), content);
  }

  async readBytes(path: string, maxBytes: number = 65536): Promise<Uint8Array> {
    const parts = workspaceParts(path);
    if (!parts.length) { throw new Error('不能读取根目录'); }
    const target = this.root + '/' + parts.join('/');
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) { throw new Error('目标不是普通文件'); }
    const file = await fs.open(target, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW | fs.OpenMode.NONBLOCK);
    try {
      const limit = Math.max(1, Math.min(20 * 1024 * 1024, maxBytes));
      const chunkLen = Math.min(stat.size, limit);
      const buf = new ArrayBuffer(Math.max(1, chunkLen));
      if (chunkLen <= 0) { return new Uint8Array(0); }
      const readLen = await fs.read(file.fd, buf);
      return new Uint8Array(buf, 0, Math.max(0, readLen));
    } finally {
      await fs.close(file);
    }
  }

  async writeBinaryFile(path: string, bytes: Uint8Array, replace: boolean = true): Promise<void> {
    const parts = workspaceParts(path);
    if (!parts.length) { throw new Error('目标文件路径无效'); }
    if (bytes.byteLength > 8 * 1024 * 1024) {
      throw new Error('二进制文件大小超过 8 MiB 上限');
    }
    await this.write(async () => {
      let dir = this.root;
      for (let i = 0; i < parts.length - 1; i += 1) {
        dir = dir + '/' + parts[i];
        await ensureDirectory(dir, true);
      }
      const target = dir + '/' + parts[parts.length - 1];
      await publishBytes(dir, target, bytes, replace);
      await this.syncWorkspaceDirectory(dir);
    });
  }

  async exportText(name: string, content: string): Promise<boolean> {
    if (workspaceParts('/' + name).length !== 1) { throw new Error('无效的导出名称'); }
    const view = new picker.DocumentViewPicker(this.context);
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [name];
    const destinations = await view.save(options);
    if (!destinations.length) { return false; }
    const file = await fs.open(destinations[0], fs.OpenMode.WRITE_ONLY);
    try {
      if ((await fs.stat(file.fd)).size > 0) { throw new Error('目标文件已有内容，请使用新文件名'); }
      await writeUtf8(file.fd, content);
    } finally {
      await fs.close(file);
    }
    return true;
  }
}
