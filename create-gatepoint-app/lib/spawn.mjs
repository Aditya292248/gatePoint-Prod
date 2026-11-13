import { spawn } from 'node:child_process';

const PACKAGE_MANAGERS = ['pnpm', 'yarn', 'bun', 'npm'];
// Arguments that cmd.exe passes through unchanged (no spaces, quotes, `%VAR%`, `&`, `|`,
// `^`, `<`, `>`), so no quoting is needed.
const SHELL_SAFE_ARG = /^[\w@+=:,./-]+$/u;

/**
 * The package manager that launched this CLI (`pnpm create`, `npx`, `yarn create`,
 * `bun create`), read from npm_config_user_agent. Defaults to npm.
 */
export function detectPackageManager(userAgent = process.env.npm_config_user_agent) {
  const name = typeof userAgent === 'string' ? userAgent.split('/')[0] : '';
  return PACKAGE_MANAGERS.includes(name) ? name : 'npm';
}

/**
 * How to spawn `command args...` on this platform.
 *
 * On Windows, npm, pnpm and yarn are `.cmd` shims. Node refuses to spawn a `.cmd` without
 * a shell (CVE-2024-27980, EINVAL), and passing an args array with `shell: true` is
 * deprecated (DEP0190) because Node does not escape it. So on Windows the command line is
 * built here from arguments that need no quoting, and anything else is refused.
 */
export function spawnSpec(command, args = [], platform = process.platform) {
  if (platform !== 'win32') {
    return { command, args: [...args], options: { shell: false } };
  }

  for (const part of [command, ...args]) {
    if (!SHELL_SAFE_ARG.test(part)) {
      throw new Error(`Refusing to run an argument that needs shell quoting on Windows: ${JSON.stringify(part)}`);
    }
  }
  return { command: [command, ...args].join(' '), args: [], options: { shell: true, windowsHide: true } };
}

/** Runs a command with inherited stdio and resolves with its exit code. */
export function runCommand(command, args, { cwd, platform = process.platform, spawnImpl = spawn } = {}) {
  const spec = spawnSpec(command, args, platform);
  return new Promise((resolve, reject) => {
    const child = spawnImpl(spec.command, spec.args, { ...spec.options, cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}
