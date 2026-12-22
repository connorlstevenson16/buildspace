// The `buildspace` command inside BuildSpace's own terminals. It only leaves a
// request in this terminal's private folder and prints the app's answer. The app
// knows who is asking from the folder, never from anything written here.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HELP = `buildspace brief                      who you are here and what to do
buildspace updates                    what happened in the other terminals since you last looked
buildspace team                       who is on the team and what each one is doing
buildspace changes [name]              what each copy changed and what would clash. With a name: its actual changes
buildspace start <name> --with <claude|codex|antigravity> --task "<what to do>"
                                      open a new agent in its own terminal and its own copy of the project`;

const fail = message => { if (hook) process.exit(0); console.error(message); process.exit(1); };
const [command = 'help', ...rest] = process.argv.slice(2);
if (['help', '--help', '-h'].includes(command)) { console.log(HELP); process.exit(0); }
// Run by the AI program itself when the user sends a message (see crew-terminals.js). Whatever it
// prints is added to that message, so it stays silent and never holds the message up.
const hook = command === 'hook';
if (hook) {
  process.on('uncaughtException', () => process.exit(0));
  process.stdin.on('error', () => {}).resume(); // the message arrives here. It isn't read or passed on.
}
if (!hook && !['brief', 'updates', 'team', 'changes', 'start'].includes(command)) fail('Unknown command.\n\n' + HELP);

const args = {}, words = [];
for (let i = 0; i < rest.length; i++) {
  if (['--with', '--task'].includes(rest[i])) args[rest[i].slice(2)] = rest[++i] ?? '';
  else words.push(rest[i]);
}
if (words.length) args.name = words.join(' ');

const dir = process.env.BUILDSPACE_LINK;
if (!dir || !existsSync(dir)) fail('This only works in a terminal opened by BuildSpace.');
const id = randomUUID(), file = name => path.join(dir, name + '-' + id + '.json');
try {
  writeFileSync(file('new'), JSON.stringify({ command, args }));
  renameSync(file('new'), file('ask')); // the app never sees half a request
} catch (error) {
  fail('Could not reach BuildSpace (' + error.code + '). If this ran in a sandbox, ask to run it outside the sandbox.');
}
// Opening an agent copies the project first and comparing reads every copy, which can take a while.
const until = Date.now() + (['start', 'changes'].includes(command) ? 120_000 : hook ? 5_000 : 15_000);
while (!existsSync(file('answer'))) {
  if (Date.now() > until) { rmSync(file('ask'), { force: true }); fail('BuildSpace did not answer. Is it still open?'); }
  await new Promise(resolve => setTimeout(resolve, 100));
}
const answer = JSON.parse(readFileSync(file('answer'), 'utf8'));
rmSync(file('answer'), { force: true });
if (!answer.ok) fail(answer.text);
if (answer.text) console.log(answer.text);
if (hook) process.exit(0);
