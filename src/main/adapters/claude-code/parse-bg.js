// True when `claude --bg` refused because the folder hasn't been trusted yet (see SPIKE.md):
// "Workspace not trusted. Run `claude` in <folder> once and accept the trust prompt, then retry."
export function isTrustError(text) {
  return /workspace not trusted/i.test(String(text ?? ''));
}

// Parses the stdout of `claude --bg ...`, e.g. "backgrounded · 9405c667 · spike-c".
// `--bg --resume <id>` prints no name: "backgrounded · 62af0fbd (idle — send a prompt to start)".
export function parseBgOutput(text) {
  const s = String(text ?? '');
  const m = /^backgrounded\s+·\s+(\S+)\s+·\s+(.+?)\s*$/m.exec(s);
  if (m) return { shortId: m[1], name: m[2] };
  const r = /^backgrounded\s+·\s+([0-9a-z]+)(?![0-9a-z])/im.exec(s);
  return r ? { shortId: r[1], name: null } : null;
}
