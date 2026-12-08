// The contract every coding-agent adapter implements. Claude Code is the full one; Codex is
// watch-only (it lists sessions and reads them, nothing else). combined.js puts them behind one.
// The rest of the app (monitor, UI) only ever talks to this shape, never to a CLI directly.
//
// interface Adapter {
//   id: string                                   e.g. 'claude-code'
//   list(): Promise<Session[]>                   every session this tool knows about
//   readTranscript(session): Promise<Transcript|null>   steps + latest activity, null if none
//   listSubagents(session): Promise<Subagent[]>  helpers spawned by the session
//   start(projectPath, { name, task }): Promise<{ shortId, name }>  (task = optional first message)   throws an error with code 'TRUST_REQUIRED'
//                                 when the tool needs a one-time interactive approval of the folder
//   attachSpec(session): Promise<{ file, args, cwd, env } | null>   command a terminal runs to open it
//   trustSpec(projectPath): Promise<{ file, args, cwd, env }>       command to approve the folder interactively
//   stop(session): Promise<void>
//   remove(session): Promise<{ removed: boolean, message: string }>
// }
//
// Session (normalised, tool-agnostic):
//   tool       adapter id that listed it ('codex'); absent means Claude Code
//   key        stable unique id used by the app (full session UUID when available)
//   shortId    id the tool's own commands accept (e.g. `claude attach <shortId>`), or null
//   name, kind ('background'|'interactive'), cwd, startedAt (ms), pid (number|null)
//   state      'working'|'blocked'|'done'|'failed'|'stopped'|null   (null = tool doesn't report it)
//   activity   'busy'|'idle'|'waiting'|null
//   waitingFor string|null   e.g. 'permission prompt'
//
// Transcript: { prompt, steps: [{ at, text, failed }], lastText, lastTextAt, lastActivityAt }
// Subagent:   { id, description, finished }

export const SESSION_STATES = ['working', 'blocked', 'done', 'failed', 'stopped'];
