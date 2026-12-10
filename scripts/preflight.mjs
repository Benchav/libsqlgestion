import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const rootDir = path.resolve(__dirname, '..');
export const isWindows = process.platform === 'win32';

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

function ok(message) {
  console.log(`  ${colors.green}✓${colors.reset} ${message}`);
}

function info(message) {
  console.log(`  ${colors.gray}ℹ${colors.reset} ${message}`);
}

function warn(message) {
  console.log(`  ${colors.yellow}⚠${colors.reset} ${message}`);
}

function fail(title, lines) {
  console.error(`\n${colors.bold}${colors.red}✖ Preflight falló: ${title}${colors.reset}`);
  for (const line of lines) {
    console.error(`  ${line}`);
  }
  console.error('');
  return false;
}

function samePath(left, right) {
  try {
    const a = fs.realpathSync(left);
    const b = fs.realpathSync(right);
    return isWindows ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return isWindows
      ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
      : path.resolve(left) === path.resolve(right);
  }
}

function checkRepositoryRoot() {
  const cwd = process.cwd();
  if (!samePath(cwd, rootDir)) {
    return fail('debes ejecutar desde la raíz del repositorio', [
      `Directorio actual: ${cwd}`,
      `Directorio esperado: ${rootDir}`,
      '',
      'Ejecuta:',
      `  cd "${rootDir}"`,
      '  npm test',
      '  npm run build',
    ]);
  }

  const required = [
    'package.json',
    path.join('backend', 'package.json'),
    path.join('frontend', 'package.json'),
  ];
  const missing = required.filter((relative) => !fs.existsSync(path.join(rootDir, relative)));
  if (missing.length > 0) {
    return fail('faltan archivos del repositorio', [
      `No se encontraron: ${missing.join(', ')}`,
      'Verifica que el checkout esté completo.',
    ]);
  }

  ok(`raíz del repositorio: ${rootDir}`);
  return true;
}

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < 20) {
    return fail('versión de Node.js no soportada', [
      `Node detectado: ${process.version}`,
      'Este proyecto requiere Node.js 20 o superior.',
      'Instala Node.js 20 LTS y vuelve a ejecutar desde la raíz.',
    ]);
  }

  ok(`Node.js ${process.version}`);
  if (major !== 20) {
    info('CI usa Node.js 20 LTS; tu versión también es compatible, pero si un módulo nativo falla prueba Node 20.');
  }
  return true;
}

function checkDependencies() {
  const backendRequire = createRequire(path.join(rootDir, 'backend', 'package.json'));
  const frontendRequire = createRequire(path.join(rootDir, 'frontend', 'package.json'));

  const missing = [];
  const resolveModule = (resolver, name, label) => {
    try {
      resolver.resolve(name);
    } catch {
      missing.push(`${label}: ${name}`);
    }
  };

  for (const name of ['typescript', 'typeorm', 'fastify', 'sqlite3', 'argon2', '@libsql/client']) {
    resolveModule(backendRequire, name, 'backend');
  }
  for (const name of ['next', 'react', 'react-dom', 'lucide-react', 'typescript']) {
    resolveModule(frontendRequire, name, 'frontend');
  }

  if (missing.length > 0) {
    return fail('faltan dependencias instaladas', [
      ...missing.map((entry) => `- ${entry}`),
      '',
      'Este repositorio usa npm workspaces. Instala desde la raíz:',
      `  cd "${rootDir}"`,
      '  npm ci',
      '',
      'No ejecutes npm ci dentro de backend/ o frontend/: puede dejar al otro workspace sin dependencias.',
    ]);
  }

  try {
    const sqlite3 = backendRequire('sqlite3');
    if (typeof sqlite3.Database !== 'function') {
      throw new Error('sqlite3 no exporta Database');
    }
  } catch (error) {
    return fail('sqlite3 no carga correctamente', [
      `Error: ${String(error?.message || error).slice(0, 1000)}`,
      '',
      'Suele indicar un binario nativo ausente o compilado para otra versión de Node.',
      'Desde la raíz ejecuta:',
      '  npm ci',
      '  npm rebuild sqlite3',
    ]);
  }

  try {
    const argon2 = backendRequire('argon2');
    if (typeof argon2.hash !== 'function') {
      throw new Error('argon2 no exporta hash');
    }
  } catch (error) {
    return fail('argon2 no carga correctamente', [
      `Error: ${String(error?.message || error).slice(0, 1000)}`,
      '',
      'Suele indicar un binario nativo ausente o compilado para otra versión de Node.',
      'Desde la raíz ejecuta:',
      '  npm ci',
      '  npm rebuild argon2',
    ]);
  }

  ok('dependencias hoisted presentes');
  ok('sqlite3 y argon2 cargan correctamente');
  return true;
}

function listNodeProcesses() {
  if (isWindows) {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
    ].join('; ');
    const output = execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const clean = output.replace(/^\uFEFF/, '').trim();
    if (!clean) return [];
    const parsed = JSON.parse(clean);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows
      .map((row) => ({
        pid: Number(row?.ProcessId),
        commandLine: typeof row?.CommandLine === 'string' ? row.CommandLine : '',
      }))
      .filter((row) => Number.isFinite(row.pid) && row.commandLine);
  }

  const output = execFileSync('ps', ['-ww', '-eo', 'pid=,args='], {
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return output
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^\s*(\d+)\s+(.*)$/);
      return match
        ? { pid: Number(match[1]), commandLine: match[2] }
        : null;
    })
    .filter((row) => row && row.commandLine);
}

function normalizeCommandLine(value) {
  return value.replace(/\\/g, '/').toLowerCase();
}

function checkNextServer() {
  let processes;
  try {
    processes = listNodeProcesses();
  } catch (error) {
    warn(`no se pudo comprobar si hay un servidor Next en ejecución (${String(error?.message || error).slice(0, 300)}).`);
    warn('Si el build falla con EPERM o EBUSY, detén "npm run dev" o "npm run start" del frontend y reintenta.');
    return true;
  }

  const nextPattern = /(?:next(?:\.js)?\s+(?:dev|start)|next-server)/i;
  const rootToken = normalizeCommandLine(rootDir);
  const rootBoundary = rootToken.endsWith('/') ? rootToken : `${rootToken}/`;
  const active = processes.filter((row) => {
    const commandLine = normalizeCommandLine(row.commandLine);
    return nextPattern.test(row.commandLine) && commandLine.includes(rootBoundary);
  });

  if (active.length > 0) {
    return fail('hay un servidor Next ejecutándose sobre este repositorio', [
      ...active.slice(0, 5).map((row) => `PID ${row.pid}: ${row.commandLine}`),
      '',
      'Detén "npm run dev" o "npm run start" del frontend antes de ejecutar tests o build.',
      'En Windows, ese proceso puede bloquear frontend/.next y provocar EPERM/EBUSY.',
    ]);
  }

  ok('no hay un servidor Next de este repositorio bloqueando .next');
  return true;
}

export function runPreflight() {
  console.log(`\n${colors.bold}${colors.cyan}🔎 Preflight de entorno${colors.reset}`);
  if (!checkRepositoryRoot()) return false;
  if (!checkNodeVersion()) return false;
  if (!checkDependencies()) return false;
  if (!checkNextServer()) return false;
  console.log(`${colors.bold}${colors.green}✓ Preflight OK${colors.reset}\n`);
  return true;
}
