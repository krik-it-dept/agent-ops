// The two program files of an installed Agent Ops. agent-ops.exe is the start
// file (build/launcher/agent-ops.cs) that agents, hooks, shortcuts and the
// startup entry use; agent-ops-app.exe is this program.

import { win32 } from 'node:path';

export const START_FILE = 'agent-ops.exe';
export const APP_FILE = 'agent-ops-app.exe';

/** The file others should start: the start file for a packaged app, otherwise the program itself. */
export function startFile(executable: string): string {
  return win32.basename(executable).toLowerCase() === APP_FILE
    ? win32.join(win32.dirname(executable), START_FILE)
    : executable;
}
