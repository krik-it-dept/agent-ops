// Command mode without Chromium: the start file agent-ops.exe (build/launcher)
// runs this in Electron's program file as plain Node (ELECTRON_RUN_AS_NODE).

import { writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import {
  answer,
  commandOf,
  print,
  runCommand,
  type CommandOutcome,
} from './command-mode';
import { HOOK_FLAG } from './modules/sessions';

// Programs started from here (git) must not inherit the switch.
delete process.env.ELECTRON_RUN_AS_NODE;
const donePipe = process.env.AGENT_OPS_DONE_PIPE;
delete process.env.AGENT_OPS_DONE_PIPE;

const command = commandOf(process.argv.slice(2));
/** Set when the command is done; only its answer is left to print. */
let outcome: CommandOutcome | undefined;

/**
 * Ends the command. Windows can need seconds to end a process on a busy PC, so
 * the start file gets the exit code first; it closes our output and ends us.
 */
function finish(code: number): void {
  if (!donePipe) process.exit(code);
  try {
    writeFileSync(`\\\\.\\pipe\\${donePipe}`, Buffer.from([code]));
  } catch {
    process.exit(code); // The start file waits for that instead.
  }
  setTimeout(() => process.exit(code), 2000);
}

async function main(): Promise<number> {
  if (!command) {
    await print(
      2,
      'Agent Ops: no command given, so nothing was saved. Use --mistake, --proof, --report, --handoff, --scorecard or --suggestions; each one explains itself when used without options.\n',
    );
    return 1;
  }
  const packaged = __dirname.includes(`app.asar${sep}`);
  const outDir = resolve(__dirname, '..');
  const repoDir = resolve(outDir, '..');
  outcome = await runCommand(command, {
    packaged,
    repoDir,
    outDir,
    resourcesDir: packaged
      ? resolve(repoDir, '..')
      : join(repoDir, 'resources'),
    env: process.env,
    cwd: process.cwd(),
  });
  await answer(outcome);
  return outcome.code;
}

// Never end without saving and without a message.
process.on('uncaughtException', () => {
  if (outcome || !command) return finish(outcome?.code ?? 1);
  void print(
    2,
    `Agent Ops ${command.label}: The command stopped unexpectedly, so it may not be saved. Check before you try again.\n`,
  ).then(() => finish(command.flag === HOOK_FLAG ? 0 : 1));
});
void main().then(finish);
