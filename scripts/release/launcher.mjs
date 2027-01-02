#!/usr/bin/env node
// Builds dist/launcher/agent-ops.exe, the start file of the app, from
// build/launcher/agent-ops.cs. It uses the C# compiler that is part of
// Windows (.NET Framework 4), so nothing has to be installed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Returns the path of the built file; throws when it cannot be built. */
export function buildLauncher(root, folder = join(root, 'dist', 'launcher')) {
  const compiler = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe',
  );
  if (!existsSync(compiler)) throw new Error(`The C# compiler of Windows is missing: ${compiler}`);
  const file = join(folder, 'agent-ops.exe');
  mkdirSync(folder, { recursive: true });
  rmSync(file, { force: true });
  const result = spawnSync(
    compiler,
    [
      '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+',
      `/win32icon:${resolve(root, 'build', 'icon.ico')}`,
      `/out:${file}`,
      resolve(root, 'build', 'launcher', 'agent-ops.cs'),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0 || !existsSync(file)) {
    throw new Error(`agent-ops.exe could not be built.\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  }
  return file;
}
