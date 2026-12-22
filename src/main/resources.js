// Is there room for another agent? Decided from this computer's own numbers, never by an AI.
// Without room, work waits in line. There is no fixed number of agents.
import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { availableMemory } from './platform.js';

const GB = 1024 ** 3;
export const STARTING_MS = 30_000; // a new program hasn't taken its memory yet
export const NEEDS = { memory: 1.5 * GB, alone: 0.7 * GB, disk: 2 * GB, processor: 0.92 };
// More new agents than this in ten minutes looks like a loop, so it stops and asks the user.
export const PACE = { ms: 10 * 60_000, most: 15 };
const gb = n => (n / GB).toFixed(1) + ' GB';

export function createResources({ cpus = os.cpus, memory = availableMemory, disk = async dir => { const s = await statfs(dir); return s.bavail * s.bsize; }, now = Date.now } = {}) {
  let last = null, busy = 0;
  // How busy the processor was since the last look, smoothed so one spike doesn't count.
  function look() {
    const sum = cpus().reduce((a, c) => { const all = Object.values(c.times).reduce((x, y) => x + y, 0); return { all: a.all + all, idle: a.idle + c.times.idle }; }, { all: 0, idle: 0 });
    if (last && sum.all > last.all) busy = busy * 0.6 + (1 - (sum.idle - last.idle) / (sum.all - last.all)) * 0.4;
    last = sum;
    return busy;
  }
  return {
    look,
    // `running`: agents working now. `starting`: programs opened a moment ago. `most`: the user's own limit, if they
    // set one. `opens`: does it need a new program? → null, or what it waits for.
    async full({ root, running = 0, starting = 0, most = null, opens = true }) {
      if (most && running >= most) return { why: 'limit', text: 'Waiting: you allow ' + most + ' at once' };
      if (!opens) return null;
      const now = await memory(), free = now === null ? null : Math.max(0, now - starting * NEEDS.alone);
      if (free !== null && free < (running ? NEEDS.memory : NEEDS.alone)) return { why: 'memory', text: 'Waiting for memory: ' + gb(free) + ' free' };
      if (running && busy > NEEDS.processor) return { why: 'processor', text: 'Waiting: the processor is busy' };
      const space = await disk(root).catch(() => null);
      if (space !== null && space < NEEDS.disk) return { why: 'disk', text: 'Waiting for disk space: ' + gb(space) + ' free' };
      return null;
    },
    tooFast: times => times.filter(t => now() - t < PACE.ms).length >= PACE.most,
  };
}
