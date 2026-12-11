import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { Environment, fileIo as fs, fileShare, fileUri, picker } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { publishText, readBoundedFile } from './LocalFileIO';

export type DataRootMode = 'sandbox' | 'public';

export interface DataRootConfig {
  mode: DataRootMode;
  path: string;
  uri: string;
}

export interface DataRootStatus {
  mode: DataRootMode;
  activePath: string;
  configuredPath: string;
  configuredUri: string;
  isPublicActive: boolean;
  fallbackReason: string;
}

export interface DataRootSwitchResult {
  status: DataRootStatus;
  copiedFiles: number;
  reusedExisting: boolean;
}

const POINTER_FILENAME: string = 'data-root-v1.json';
const DEFAULT_PUBLIC_SUBDIR: string = 'DDA';
const MAX_MIGRATE_FILE_BYTES: number = 32 * 1024 * 1024;
const MAX_MIGRATE_DEPTH: number = 12;

let cachedActiveRoot: string = '';
let cachedStatus: DataRootStatus | undefined = undefined;

function normalizePath(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function pointerFilePath(context: common.UIAbilityContext): string {
  return normalizePath(context.filesDir) + '/' + POINTER_FILENAME;
}

function supportsFolderObtain(): boolean {
  try {
    return canIUse('SystemCapability.FileManagement.File.Environment.FolderObtain');
  } catch (_) {
    return false;
  }
}

function supportsFolderAuthorization(): boolean {
  try {
    return canIUse('SystemCapability.FileManagement.AppFileService.FolderAuthorization');
  } catch (_) {
    return false;
  }
}

function supportsFolderSelection(): boolean {
  try {
    return canIUse('SystemCapability.FileManagement.UserFileService.FolderSelection');
  } catch (_) {
    return false;
  }
}

function publicPermissionForPath(dirPath: string): Permissions | undefined {
  const normalized = normalizePath(dirPath);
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

async function requestPermission(context: common.UIAbilityContext, permission: Permissions): Promise<boolean> {
  try {
    const manager = abilityAccessCtrl.createAtManager();
    const result = await manager.requestPermissionsFromUser(context, [permission]);
    return Array.isArray(result.authResults) && result.authResults.length > 0 && result.authResults[0] === 0;
  } catch (_) {
    return false;
  }
}

async function requestPermissionOnSetting(context: common.UIAbilityContext, permission: Permissions): Promise<boolean> {
  try {
    const manager = abilityAccessCtrl.createAtManager();
    const result = await manager.requestPermissionOnSetting(context, [permission]);
    return Array.isArray(result) && result.length > 0 && result[0] === 0;
  } catch (_) {
    return false;
  }
}

async function persistFolderUri(uri: string): Promise<void> {
  if (!uri || !supportsFolderAuthorization()) {
    return;
  }
  const rwPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE
  };
  try {
    await fileShare.persistPermission([rwPolicy]);
  } catch (_) {
    // Best-effort persistence; session grant still works.
  }
}

async function activateFolderUri(uri: string): Promise<void> {
  if (!uri || !supportsFolderAuthorization()) {
    return;
  }
  const rwPolicy: fileShare.PolicyInfo = {
    uri: uri,
    operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE
  };
  try {
    await fileShare.activatePermission([rwPolicy]);
  } catch (_) {
    // Best-effort activation; caller verifies actual directory access.
  }
}

async function ensureDir(dirPath: string): Promise<void> {
  const normalized = normalizePath(dirPath);
  try {
    await fs.mkdir(normalized);
  } catch (err) {
    if ((err as BusinessError).code !== 13900015) {
      throw err as Error;
    }
  }
  const stat = await fs.lstat(normalized);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('目标路径不是有效目录');
  }
}

async function canReadWriteDirectory(dirPath: string): Promise<boolean> {
  const normalized = normalizePath(dirPath);
  if (!normalized) {
    return false;
  }
  try {
    await ensureDir(normalized);
    await fs.listFile(normalized);
    const probe = normalized + '/.dda-rw-probe';
    const file = await fs.open(probe, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
    try {
      await fs.write(file.fd, 'ok');
    } finally {
      await fs.close(file);
    }
    try {
      await fs.unlink(probe);
    } catch (_) {
      // Ignore probe cleanup error.
    }
    return true;
  } catch (_) {
    return false;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(path);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch (_) {
    return false;
  }
}

async function readPointerConfig(context: common.UIAbilityContext): Promise<DataRootConfig | null> {
  const path = pointerFilePath(context);
  try {
    const text = await fs.readText(path);
    const parsed = JSON.parse(text) as DataRootConfig;
    if (!parsed || (parsed.mode !== 'sandbox' && parsed.mode !== 'public')) {
      return null;
    }
    return {
      mode: parsed.mode,
      path: typeof parsed.path === 'string' ? normalizePath(parsed.path) : '',
      uri: typeof parsed.uri === 'string' ? parsed.uri.trim() : ''
    };
  } catch (err) {
    if ((err as BusinessError).code === 13900002) {
      return null;
    }
    return null;
  }
}

async function writePointerConfig(context: common.UIAbilityContext, config: DataRootConfig): Promise<void> {
  const sandboxDir = normalizePath(context.filesDir);
  await publishText(sandboxDir, pointerFilePath(context), JSON.stringify(config), true);
}

async function tryActivatePublicPath(
  context: common.UIAbilityContext,
  targetPath: string,
  targetUri: string,
  allowSettingDialog: boolean
): Promise<boolean> {
  const normalized = normalizePath(targetPath);
  if (!normalized) {
    return false;
  }
  let uri = targetUri.trim();
  if (!uri) {
    try {
      uri = fileUri.getUriFromPath(normalized);
    } catch (_) {
      uri = '';
    }
  }
  if (uri) {
    await activateFolderUri(uri);
  }
  if (await canReadWriteDirectory(normalized)) {
    return true;
  }
  const permission = publicPermissionForPath(normalized);
  if (permission) {
    const granted = await requestPermission(context, permission);
    if (granted && await canReadWriteDirectory(normalized)) {
      return true;
    }
    if (allowSettingDialog) {
      const settingGranted = await requestPermissionOnSetting(context, permission);
      if (settingGranted && await canReadWriteDirectory(normalized)) {
        return true;
      }
    }
  }
  return await canReadWriteDirectory(normalized);
}

async function copySingleFile(srcPath: string, dstPath: string, overwrite: boolean): Promise<boolean> {
  if (!overwrite && await fileExists(dstPath)) {
    return false;
  }
  const srcStat = await fs.lstat(srcPath);
  if (!srcStat.isFile() || srcStat.isSymbolicLink() || srcStat.size > MAX_MIGRATE_FILE_BYTES) {
    return false;
  }
  const srcFile = await fs.open(srcPath, fs.OpenMode.READ_ONLY | fs.OpenMode.NOFOLLOW);
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedFile(srcFile.fd, MAX_MIGRATE_FILE_BYTES);
  } finally {
    await fs.close(srcFile);
  }
  const dstDir = dstPath.substring(0, dstPath.lastIndexOf('/'));
  await ensureDir(dstDir);
  const dstFile = await fs.open(dstPath, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const chunk = bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + bytes.byteLength);
      const written = await fs.write(dstFile.fd, chunk);
      if (written <= 0) {
        throw new Error('迁移文件写入未完成');
      }
      offset += written;
    }
  } finally {
    await fs.close(dstFile);
  }
  return true;
}

async function copyDirectoryRecursive(
  srcDir: string,
  dstDir: string,
  overwrite: boolean,
  depth: number
): Promise<number> {
  if (depth > MAX_MIGRATE_DEPTH) {
    return 0;
  }
  let names: string[];
  try {
    names = await fs.listFile(srcDir);
  } catch (_) {
    return 0;
  }
  await ensureDir(dstDir);
  let copied = 0;
  for (const name of names) {
    if (!name || name === '.' || name === '..' || name.startsWith('.pending-') || name === '.dda-rw-probe') {
      continue;
    }
    const srcChild = srcDir + '/' + name;
    const dstChild = dstDir + '/' + name;
    try {
      const stat = await fs.lstat(srcChild);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        copied += await copyDirectoryRecursive(srcChild, dstChild, overwrite, depth + 1);
      } else if (stat.isFile()) {
        if (await copySingleFile(srcChild, dstChild, overwrite)) {
          copied++;
        }
      }
    } catch (_) {
      // Best-effort per-file migration; continue copying remaining files.
    }
  }
  return copied;
}

function isRuntimeDataFile(name: string): boolean {
  return name === 'workbench-v1.json' ||
    (name.startsWith('checkpoint.') && name.endsWith('.json')) ||
    (name.startsWith('git-remote.') && name.endsWith('.json'));
}

function isRuntimeDataSubdir(name: string): boolean {
  return name === 'chat-images' || name === 'workspace' || name === 'projects';
}

async function migrateRuntimeData(srcDir: string, dstDir: string, overwrite: boolean): Promise<number> {
  const cleanSrc = normalizePath(srcDir);
  const cleanDst = normalizePath(dstDir);
  if (!cleanSrc || !cleanDst || cleanSrc === cleanDst) {
    return 0;
  }
  await ensureDir(cleanDst);
  let names: string[];
  try {
    names = await fs.listFile(cleanSrc);
  } catch (_) {
    return 0;
  }
  let copied = 0;
  for (const name of names) {
    if (name === POINTER_FILENAME || name.startsWith('.pending-') || name === '.dda-rw-probe') {
      continue;
    }
    const srcPath = cleanSrc + '/' + name;
    const dstPath = cleanDst + '/' + name;
    try {
      const stat = await fs.lstat(srcPath);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isFile() && isRuntimeDataFile(name)) {
        if (await copySingleFile(srcPath, dstPath, overwrite)) {
          copied++;
        }
      } else if (stat.isDirectory() && isRuntimeDataSubdir(name)) {
        copied += await copyDirectoryRecursive(srcPath, dstPath, overwrite, 0);
      }
    } catch (_) {
      // Continue migrating remaining entries.
    }
  }
  return copied;
}

export function resolveDataRoot(context: common.UIAbilityContext): string {
  if (cachedActiveRoot) {
    return cachedActiveRoot;
  }
  return normalizePath(context.filesDir);
}

export function isUsingPublicDataRoot(): boolean {
  return cachedStatus?.isPublicActive === true;
}

export function getDataRootStatus(context: common.UIAbilityContext): DataRootStatus {
  if (cachedStatus) {
    return cachedStatus;
  }
  const sandboxDir = normalizePath(context.filesDir);
  return {
    mode: 'sandbox',
    activePath: sandboxDir,
    configuredPath: sandboxDir,
    configuredUri: '',
    isPublicActive: false,
    fallbackReason: ''
  };
}

function setCachedStatus(status: DataRootStatus): DataRootStatus {
  cachedActiveRoot = status.activePath;
  cachedStatus = status;
  return status;
}

export function getDefaultPublicDocumentsDataDir(): string {
  if (!supportsFolderObtain()) {
    return '';
  }
  try {
    const docsDir = normalizePath(Environment.getUserDocumentDir());
    if (docsDir) {
      return docsDir + '/' + DEFAULT_PUBLIC_SUBDIR;
    }
  } catch (_) {
    // Fall through to Download dir check.
  }
  return '';
}

export async function initializeDataRoot(context: common.UIAbilityContext): Promise<DataRootStatus> {
  const sandboxDir = normalizePath(context.filesDir);
  const saved = await readPointerConfig(context);

  if (saved && saved.mode === 'public' && saved.path) {
    const ok = await tryActivatePublicPath(context, saved.path, saved.uri, false);
    if (ok) {
      return setCachedStatus({
        mode: 'public',
        activePath: saved.path,
        configuredPath: saved.path,
        configuredUri: saved.uri,
        isPublicActive: true,
        fallbackReason: ''
      });
    }
    return setCachedStatus({
      mode: 'public',
      activePath: sandboxDir,
      configuredPath: saved.path,
      configuredUri: saved.uri,
      isPublicActive: false,
      fallbackReason: '已配置的个人公共目录当前无读写权限，已临时回退到应用沙箱；请在「设置 → 存储」中点击「重新授权目录」。'
    });
  }

  if (saved && saved.mode === 'sandbox') {
    return setCachedStatus({
      mode: 'sandbox',
      activePath: sandboxDir,
      configuredPath: sandboxDir,
      configuredUri: '',
      isPublicActive: false,
      fallbackReason: ''
    });
  }

  // First launch on this version: attempt automatic Documents/DDA setup when supported.
  if (supportsFolderObtain()) {
    const granted = await requestPermission(context, 'ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY');
    if (granted) {
      const publicDir = getDefaultPublicDocumentsDataDir();
      if (publicDir && await canReadWriteDirectory(publicDir)) {
        const publicHasData = await fileExists(publicDir + '/workbench-v1.json');
        const sandboxHasData = await fileExists(sandboxDir + '/workbench-v1.json');
        if (sandboxHasData && !publicHasData) {
          await migrateRuntimeData(sandboxDir, publicDir, false);
        }
        let uri = '';
        try {
          uri = fileUri.getUriFromPath(publicDir);
        } catch (_) {
          uri = '';
        }
        await writePointerConfig(context, { mode: 'public', path: publicDir, uri: uri });
        return setCachedStatus({
          mode: 'public',
          activePath: publicDir,
          configuredPath: publicDir,
          configuredUri: uri,
          isPublicActive: true,
          fallbackReason: ''
        });
      }
    }
  }

  // Record explicit sandbox choice so startup does not repeatedly prompt on unsupported/denied devices.
  try {
    await writePointerConfig(context, { mode: 'sandbox', path: '', uri: '' });
  } catch (_) {
    // Non-fatal pointer write failure.
  }
  return setCachedStatus({
    mode: 'sandbox',
    activePath: sandboxDir,
    configuredPath: sandboxDir,
    configuredUri: '',
    isPublicActive: false,
    fallbackReason: ''
  });
}

async function applyPublicTarget(
  context: common.UIAbilityContext,
  targetPath: string,
  targetUri: string
): Promise<DataRootSwitchResult> {
  const normalizedTarget = normalizePath(targetPath);
  if (!normalizedTarget) {
    throw new Error('目标公共目录路径无效');
  }
  const currentRoot = resolveDataRoot(context);
  if (normalizedTarget === currentRoot && isUsingPublicDataRoot()) {
    return {
      status: getDataRootStatus(context),
      copiedFiles: 0,
      reusedExisting: true
    };
  }
  const ok = await tryActivatePublicPath(context, normalizedTarget, targetUri, true);
  if (!ok) {
    throw new Error('未获得该公共目录的读写权限，请在系统弹窗或设置中允许访问后重试');
  }
  const targetAlreadyHasState = await fileExists(normalizedTarget + '/workbench-v1.json');
  const copied = targetAlreadyHasState
    ? 0
    : await migrateRuntimeData(currentRoot, normalizedTarget, false);

  await writePointerConfig(context, {
    mode: 'public',
    path: normalizedTarget,
    uri: targetUri.trim()
  });

  const status = setCachedStatus({
    mode: 'public',
    activePath: normalizedTarget,
    configuredPath: normalizedTarget,
    configuredUri: targetUri.trim(),
    isPublicActive: true,
    fallbackReason: ''
  });
  return {
    status: status,
    copiedFiles: copied,
    reusedExisting: targetAlreadyHasState
  };
}

export async function switchDataRootToPublicDocuments(context: common.UIAbilityContext): Promise<DataRootSwitchResult> {
  if (!supportsFolderObtain()) {
    throw new Error('当前设备不支持直接获取个人文档目录，请使用「自选公共目录」');
  }
  const granted = await requestPermission(context, 'ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY');
  if (!granted) {
    const settingGranted = await requestPermissionOnSetting(context, 'ohos.permission.READ_WRITE_DOCUMENTS_DIRECTORY');
    if (!settingGranted) {
      throw new Error('未授予个人文档目录读写权限，请改用「自选公共目录」或在系统设置中开启权限');
    }
  }
  const targetDir = getDefaultPublicDocumentsDataDir();
  if (!targetDir) {
    throw new Error('无法获取个人文档目录路径，请使用「自选公共目录」');
  }
  let uri = '';
  try {
    uri = fileUri.getUriFromPath(targetDir);
  } catch (_) {
    uri = '';
  }
  return await applyPublicTarget(context, targetDir, uri);
}

export async function switchDataRootToPickedFolder(
  context: common.UIAbilityContext
): Promise<DataRootSwitchResult | undefined> {
  if (!supportsFolderSelection()) {
    throw new Error('当前设备不支持系统文件夹选择器');
  }
  const view = new picker.DocumentViewPicker(context);
  const options = new picker.DocumentSelectOptions();
  options.selectMode = picker.DocumentSelectMode.FOLDER;
  options.maxSelectNumber = 1;
  const uris = await view.select(options);
  if (!uris.length) {
    return undefined;
  }
  const uri = uris[0];
  await persistFolderUri(uri);
  const parsed = new fileUri.FileUri(uri);
  const targetPath = normalizePath(parsed.path || '');
  if (!targetPath) {
    throw new Error('无法解析所选目录的本地路径');
  }
  return await applyPublicTarget(context, targetPath, uri);
}

export async function switchDataRootToSandbox(context: common.UIAbilityContext): Promise<DataRootSwitchResult> {
  const sandboxDir = normalizePath(context.filesDir);
  const currentRoot = resolveDataRoot(context);
  let copied = 0;
  if (currentRoot !== sandboxDir) {
    copied = await migrateRuntimeData(currentRoot, sandboxDir, true);
  }
  await writePointerConfig(context, { mode: 'sandbox', path: '', uri: '' });
  const status = setCachedStatus({
    mode: 'sandbox',
    activePath: sandboxDir,
    configuredPath: sandboxDir,
    configuredUri: '',
    isPublicActive: false,
    fallbackReason: ''
  });
  return {
    status: status,
    copiedFiles: copied,
    reusedExisting: false
  };
}

export async function reauthorizeConfiguredDataRoot(context: common.UIAbilityContext): Promise<DataRootStatus> {
  const saved = await readPointerConfig(context);
  if (!saved || saved.mode !== 'public' || !saved.path) {
    return getDataRootStatus(context);
  }
  const ok = await tryActivatePublicPath(context, saved.path, saved.uri, true);
  if (!ok) {
    throw new Error('仍无法读写已配置的公共目录，请点击「自选公共目录」重新选择');
  }
  return setCachedStatus({
    mode: 'public',
    activePath: saved.path,
    configuredPath: saved.path,
    configuredUri: saved.uri,
    isPublicActive: true,
    fallbackReason: ''
  });
}
