// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { PlanDetail, Snapshot } from './model'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** The last snapshot; builds one first when there is none. */
    'snapshot.get': { output: Snapshot }
    /** Reads everything again now. */
    'snapshot.refresh': { output: Snapshot }
    /** Shows an Orca workspace, as clicking it in the sidebar does. */
    'workspace.jump': { input: { workspaceId: string }; output: { opened: boolean } }
    /** The steps of one plan (`key` is `workspace/file.md` as in the snapshot), read from its file now. */
    'plan.steps': { input: { key: string }; output: PlanDetail }
    /** Starts the installed Agent Ops program. */
    'agentops.open': { output: { opened: boolean; reason: string } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after each refresh. */
    'snapshot.changed': Snapshot
  }
}
