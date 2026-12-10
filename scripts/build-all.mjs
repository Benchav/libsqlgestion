import path from 'path';
import { rootDir, runPreflight } from './preflight.mjs';
import { spawnNpm } from './npm-command.mjs';

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

function logHeader(text) {
  console.log(`\n${colors.bold}${colors.cyan}================================================================${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}   ${text}${colors.reset}`);
  console.log(`${colors.bold}${colors.cyan}================================================================${colors.reset}\n`);
}

function runStage(stageNumber, totalStages, title, cwd, args) {
  return new Promise((resolve) => {
    console.log(`${colors.bold}${colors.blue}▶ [${stageNumber}/${totalStages}] ${title}...${colors.reset}`);
    const startTime = Date.now();
    const proc = spawnNpm(args, {
      cwd: path.resolve(rootDir, cwd),
      env: { ...process.env, FORCE_COLOR: '1' },
    });

    proc.on('close', (code) => {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
      if (code === 0) {
        console.log(`\n${colors.bold}${colors.green}✔ [${stageNumber}/${totalStages}] ${title} PASSED (${elapsed}s)${colors.reset}\n`);
        resolve({ ok: true, elapsed });
      } else {
        console.log(`\n${colors.bold}${colors.red}✖ [${stageNumber}/${totalStages}] ${title} FAILED with code ${code ?? 'signal'} (${elapsed}s)${colors.reset}\n`);
        resolve({ ok: false, elapsed, code: code ?? 1 });
      }
    });

    proc.on('error', (err) => {
      console.error(`\n${colors.bold}${colors.red}✖ Error launching process: ${err.message}${colors.reset}\n`);
      resolve({ ok: false, elapsed: 0, code: 1 });
    });
  });
}

async function main() {
  const globalStart = Date.now();

  logHeader('LIBSQLITE BUILD: BACKEND + FRONTEND');

  if (!runPreflight()) {
    console.log(`${colors.bold}${colors.red}❌ BUILD ABORTADO EN EL PREFLIGHT.${colors.reset}\n`);
    process.exit(1);
  }

  const stages = [
    { title: 'Backend: TypeScript', cwd: 'backend', args: ['run', 'build'] },
    { title: 'Frontend: Next.js production build', cwd: 'frontend', args: ['run', 'build'] },
  ];

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    const res = await runStage(i + 1, stages.length, stage.title, stage.cwd, stage.args);
    if (!res.ok) {
      const totalElapsed = ((Date.now() - globalStart) / 1000).toFixed(2);
      console.log(`${colors.bold}${colors.red}================================================================${colors.reset}`);
      console.log(`${colors.bold}${colors.red} ❌ BUILD FALLÓ EN LA ETAPA [${i + 1}/${stages.length}]: ${stage.title}${colors.reset}`);
      if (stage.cwd === 'frontend') {
        console.log(`${colors.gray} Si el error es EPERM/EBUSY en .next, detén "npm run dev" o "npm run start" del frontend y reintenta.${colors.reset}`);
      }
      console.log(`${colors.gray} Tiempo transcurrido hasta el fallo: ${totalElapsed}s${colors.reset}`);
      console.log(`${colors.bold}${colors.red}================================================================${colors.reset}\n`);
      process.exit(1);
    }
  }

  const totalElapsed = ((Date.now() - globalStart) / 1000).toFixed(2);
  console.log(`\n${colors.bold}${colors.green}✅ BUILD COMPLETO (${totalElapsed}s)${colors.reset}\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal build runner error:', err);
  process.exit(1);
});
