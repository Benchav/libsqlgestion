import fs from 'fs';
import { spawn } from 'child_process';
import { rootDir } from './preflight.mjs';

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

/**
 * Returns a child-process invocation for npm that does not use the `shell`
 * option. Node 24 warns about `shell: true` with an argument array (DEP0190),
 * and PowerShell renders that warning as a false "NativeCommandError".
 */
export function npmInvocation(args) {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && fs.existsSync(npmExecPath)) {
    if (/\.(?:c?js|mjs)$/i.test(npmExecPath)) {
      return { command: process.execPath, args: [npmExecPath, ...args] };
    }
    if (!isWindows) {
      return { command: npmExecPath, args };
    }
  }

  if (isWindows) {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', [npmCmd, ...args].join(' ')],
    };
  }

  return { command: 'npm', args };
}

export function spawnNpm(args, options = {}) {
  const invocation = npmInvocation(args);
  return spawn(invocation.command, invocation.args, {
    cwd: options.cwd || rootDir,
    stdio: options.stdio || 'inherit',
    env: options.env || process.env,
    windowsHide: true,
  });
}
