const RUNTIME_ALLOW = [
  /^PATH$/iu,
  /^HOME$/u,
  /^USER$/u,
  /^USERNAME$/iu,
  /^COMPUTERNAME$/iu,
  /^OS$/iu,
  /^LOGNAME$/u,
  /^LANG$/u,
  /^LC_[A-Z0-9_]+$/u,
  /^XDG_[A-Z0-9_]+$/u,
  /^DDA_(?!.*(?:KEY|TOKEN|SECRET|PASSWORD))[A-Z0-9_]+$/u,
  // DDA_*_KEY_ENV holds the name of a credential variable, not a secret
  // value, so the runtime needs it to know which variable to read.
  /^DDA_[A-Z0-9_]*_KEY_ENV$/u,
  /^TERM$/u,
  /^SHELL$/u,
  /^TMPDIR$/u,
  /^TZ$/u,
  /^USERPROFILE$/iu,
  /^APPDATA$/iu,
  /^LOCALAPPDATA$/iu,
  /^HOMEDRIVE$/iu,
  /^HOMEPATH$/iu,
  /^SystemDrive$/iu,
  /^SystemRoot$/iu,
  /^WINDIR$/iu,
  /^ProgramData$/iu,
  /^ALLUSERSPROFILE$/iu,
  /^PUBLIC$/iu,
  /^ProgramW6432$/iu,
  /^CommonProgramFiles(?:\(x86\))?$/iu,
  /^CommonProgramW6432$/iu,
  /^PSModulePath$/iu,
  /^NUMBER_OF_PROCESSORS$/iu,
  /^PROCESSOR_ARCHITECTURE$/iu,
  /^PROCESSOR_ARCHITEW6432$/iu,
  /^OneDrive$/iu,
  /^TEMP$/iu,
  /^TMP$/iu,
  /^PATHEXT$/iu,
  /^COMSPEC$/iu,
  /^ProgramFiles(?:\(x86\))?$/iu,
  /^DEVECO_(?!.*(?:KEY|TOKEN|SECRET|PASSWORD))[A-Z0-9_]+$/u,
  /^OHOS_SDK_HOME$/u,
  /^OHPM_HOME$/u,
  /^HVIGOR_USER_HOME$/u,
  /^JAVA_HOME$/u,
  /^CARGO_HOME$/iu,
  /^RUSTUP_HOME$/iu,
  /^GOPATH$/iu,
  /^GOROOT$/iu,
  /^PYTHONHOME$/iu,
  /^PYTHONPATH$/iu,
  /^VIRTUAL_ENV$/iu,
  /^CONDA_PREFIX$/iu,
  /^ANDROID_HOME$/iu,
  /^ANDROID_SDK_ROOT$/iu,
  /^GRADLE_USER_HOME$/iu,
  /^MAVEN_HOME$/iu,
  /^M2_HOME$/iu,
  /^PNPM_HOME$/iu,
  /^NVM_HOME$/iu,
  /^NVM_SYMLINK$/iu,
  /^FNM_DIR$/iu,
  /^VOLTA_HOME$/iu,
  /^BUN_INSTALL$/iu,
  /^DENO_INSTALL$/iu,
  /^DOTNET_ROOT$/iu,
  /^VCPKG_ROOT$/iu,
  /^CMAKE_PREFIX_PATH$/iu,
  /^PKG_CONFIG_PATH$/iu,
  /^NODE_EXTRA_CA_CERTS$/iu,
  /^SSL_CERT_FILE$/iu,
  /^SSL_CERT_DIR$/iu,
  /^NPM_CONFIG_REGISTRY$/iu,
  /^PIP_INDEX_URL$/iu,
  /^UV_INDEX_URL$/iu,
  /^HF_HOME$/iu,
  /^HF_ENDPOINT$/iu
];

const SECRET_KEY = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION)(?:_|$)/iu;
const SECRET_TEXT = /Bearer\s+\S+|((?:api[_-]?key|token|authorization|password)\s*[=:]\s*)\S+|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/giu;

const isAllowedRuntimeKey = (key, extraKeys) => extraKeys.has(key)
  || RUNTIME_ALLOW.some((pattern) => pattern.test(key));

/**
 * Environment passed to the runtime process. Provider key variables are
 * forwarded only when the caller names them. Values are never returned by
 * the redaction helpers.
 */
export function buildRuntimeEnv(input = {}, { extraKeys = [] } = {}) {
  const allowedExtras = new Set(extraKeys.filter((key) => typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)));
  const env = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string') continue;
    if (!isAllowedRuntimeKey(key, allowedExtras)) continue;
    env[key] = value;
  }
  return env;
}

/**
 * Controlled children receive only the declared delta. The parent environment
 * is not copied.
 */
export function buildChildEnv(delta = {}) {
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) throw new Error('CHILD_ENV_INVALID');
  const env = {};
  const entries = Object.entries(delta);
  if (entries.length > 32) throw new Error('CHILD_ENV_INVALID');
  for (const [key, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || SECRET_KEY.test(key) || typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
      throw new Error('CHILD_ENV_INVALID');
    }
    env[key] = value;
  }
  return env;
}

export function redactText(value) {
  return String(value ?? '').replace(SECRET_TEXT, (match, prefix) => {
    if (prefix) return `${prefix}[REDACTED]`;
    return /^Bearer\s/iu.test(match) ? 'Bearer [REDACTED]' : '[REDACTED]';
  });
}
