import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import { summarizePlaywrightJsonFile } from '../utils/playwright-result-summary';
import { select, input, confirm } from '@inquirer/prompts';
import { getQaDefaultObjects } from '../utils/qa-config';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const ROOT = path.resolve(__dirname, '..');

function run(cmd: string, args: string[], cwd = ROOT): Promise<number> {
  return new Promise((resolve) => {
    const child =
      process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx')
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmd, ...args], {
            cwd,
            stdio: 'inherit',
            shell: false,
          })
        : spawn(cmd, args, { cwd, stdio: 'inherit', shell: false });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<void> {
  console.log('SF QA Automation — interactive launcher\n');

  const action = await select({
    message: 'What would you like to do?',
    choices: [
      { name: 'Bootstrap workspace', value: 'bootstrap' },
      { name: 'Generate tests from metadata', value: 'generate' },
      { name: 'Run tests', value: 'run' },
      { name: 'Debug tests', value: 'debug' },
      { name: 'Explore a page (CLI)', value: 'explore' },
      { name: 'Generate flow skeleton', value: 'flow' },
      { name: 'Health check (doctor)', value: 'doctor' },
      { name: 'Cleanup test data', value: 'cleanup' },
      { name: 'Metadata diff', value: 'diff' },
      { name: 'Validate tests', value: 'validate' },
      { name: 'Stats', value: 'stats' },
      { name: 'Exit', value: 'exit' },
    ],
  });

  if (action === 'exit') return;

  if (action === 'bootstrap') {
    await run('npm', ['run', 'qa:bootstrap'], ROOT);
    return;
  }

  if (action === 'generate') {
    const objs = await input({
      message: 'Objects (comma-separated)',
      default: getQaDefaultObjects().join(','),
    });
    await run('npm', ['run', 'qa:generate', '--', '--objects', objs], ROOT);
    return;
  }

  if (action === 'run') {
    const mode = await select({
      message: 'Which tests?',
      choices: [
        { name: 'All', value: 'all' },
        { name: 'Generated only', value: 'gen' },
        { name: 'Custom only', value: 'custom' },
        { name: 'Last failed', value: 'failed' },
        { name: 'Specific path', value: 'path' },
      ],
    });
    const headed = await confirm({ message: 'Headed browser?', default: true });
    const evidence = await select({
      message: 'Evidence level?',
      choices: [
        { name: 'Default', value: 'default' },
        { name: 'Light', value: 'light' },
        { name: 'Normal', value: 'normal' },
        { name: 'Full', value: 'full' },
      ],
    });
    const jiraId = await input({
      message: 'Jira ID (optional)',
      default: '',
    });
    const args = ['run', 'qa:run', '--'];
    if (mode === 'gen') args.push('--tests', 'tests/generated/');
    if (mode === 'custom') args.push('--tests', 'tests/custom/');
    if (mode === 'failed') args.push('--last-failed');
    if (mode === 'path') {
      const pathArg = await input({ message: 'Test path', default: 'tests/custom/' });
      args.push('--tests', pathArg);
    }
    args.push(headed ? '--headed' : '--headless');
    if (evidence !== 'default') args.push('--evidence', evidence);
    if (jiraId) args.push('--jira', jiraId);
    const env = { ...process.env, HEADED: headed ? 'true' : 'false' };
    await new Promise<void>((resolve) => {
      const child =
        process.platform === 'win32'
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', ...args], {
              cwd: ROOT,
              stdio: 'inherit',
              shell: false,
              env,
            })
          : spawn('npm', args, { cwd: ROOT, stdio: 'inherit', shell: false, env });
      child.on('close', () => resolve());
    });

    const jsonPath = path.join(ROOT, 'test-results', 'playwright-results.json');
    if (fs.existsSync(jsonPath)) {
      summarizePlaywrightJsonFile(jsonPath);
    }

    const again = await select({
      message: 'Post-run',
      choices: [
        { name: 'Return to menu', value: 'menu' },
        { name: 'Show failure summary (RCA) again', value: 'rca' },
        { name: 'Open HTML report', value: 'report' },
        { name: 'Re-run last failed', value: 'failed' },
      ],
    });
    if (again === 'rca' && fs.existsSync(jsonPath)) {
      summarizePlaywrightJsonFile(jsonPath);
    }
    if (again === 'report') {
      await run('npx', ['playwright', 'show-report', 'reports/html'], ROOT);
    }
    if (again === 'failed') {
      await run('npx', ['playwright', 'test', '--last-failed'], ROOT);
    }
    return;
  }

  if (action === 'debug') {
    const pathArg = await input({ message: 'Test path (optional)', default: '' });
    const args = ['run', 'qa:debug', '--'];
    if (pathArg) args.push(pathArg);
    await run('npm', args, ROOT);
    return;
  }

  if (action === 'explore') {
    const obj = await input({ message: 'Object API name', default: 'Account' });
    const persona = await input({ message: 'Persona / profile name', default: 'System Administrator' });
    await run('npx', ['tsx', 'cli/explore.ts', '--', '--object', obj, '--persona', persona], ROOT);
    return;
  }

  if (action === 'flow') {
    const flowName = await input({ message: 'Flow API name', default: 'Customer_Onboarding' });
    await run('npm', ['run', 'qa:flow', '--', '--flow', flowName], ROOT);
    return;
  }

  if (action === 'doctor') {
    await run('npm', ['run', 'qa:doctor'], ROOT);
    return;
  }

  if (action === 'cleanup') {
    const days = await input({ message: 'Delete records older than (days)', default: '7' });
    await run('npm', ['run', 'qa:cleanup', '--', '--older-than', days], ROOT);
    return;
  }

  if (action === 'diff') {
    const objs = await input({
      message: 'Objects (comma-separated)',
      default: getQaDefaultObjects().join(','),
    });
    await run('npm', ['run', 'qa:diff', '--', '--objects', objs], ROOT);
    return;
  }

  if (action === 'validate') {
    await run('npm', ['run', 'qa:validate'], ROOT);
    return;
  }

  if (action === 'stats') {
    await run('npx', ['tsx', 'cli/stats.ts'], ROOT);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
