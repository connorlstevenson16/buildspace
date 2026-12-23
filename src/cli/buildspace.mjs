// The `buildspace` command inside BuildSpace's own terminals. It only leaves a
// request in this terminal's private folder and prints the app's answer. The app
// knows who is asking from the folder, never from anything written here.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HELP = `Run "buildspace brief" first. It says who you are here and which of these you can use.

buildspace brief                      who you are here and what to do
buildspace updates                    what happened in the other terminals since you last looked
buildspace team                       who is on the team, every task and what each one is doing
buildspace changes [name]             what each copy changed and what would clash. With a name: its actual changes

About your own task
buildspace done --report "..."        report it as finished. BuildSpace saves your work and runs the tests
buildspace ask "..."                  ask whoever gave you the task
buildspace blocked "..."              say why you can't go on
buildspace note "..."                 say how it's going
buildspace check                      run the project's tests
buildspace sync                       bring the main branch and the finished work you build on into your copy
buildspace wait                       ends when there is news for you. For Antigravity, which runs it in the background

Handing out work
buildspace start <name> --level <light|normal|hard> --task "..."     one agent with one task. BuildSpace picks the AI and the model
buildspace start <task> --agent <name> --level <...> --task "..."     more work for an agent you already have. It waits its turn
buildspace plan "..."                 set the objective for a plan with several tasks
buildspace task <name> --level <light|normal|hard> --task "..." [--after "a, b"] [--agent <name>]     add a task to it
buildspace go                         start the plan
buildspace accept <task>              the reported work is good
buildspace revise <task> --task "..."     ask for changes
buildspace answer|tell <agent> --task "..."     answer a question, or send a message
  --new "why"                         with start or task: a new agent, although one already knows that part
  --level <light|normal|hard>         with start or task: how hard it is, which decides the model. In doubt, the higher one
  --model <name>                      with start or task: exactly this model, when the user asked for it
  --with <claude|codex|antigravity>   with start or task: this AI, when there is a reason for it
  --why "..."                         that reason. Needed for your own AI when the others got fewer agents
buildspace retry <task> [--with <ai>] [--task "..."] [--after "a, b"]     try a stopped task again
buildspace cancel <task>
buildspace merge <agent>              put its finished work into the main branch, when the user just told you to
buildspace keep <agent>               don't merge it after all
buildspace checks --task "npm test"   propose the test command. The user decides
buildspace finish --report "..."      everything is accepted: tell the user`;

const known = ['brief', 'updates', 'team', 'changes', 'wait', 'start', 'accept', 'revise', 'answer', 'tell', 'retry', 'cancel', 'merge', 'keep', 'plan', 'task', 'go', 'finish', 'checks', 'done', 'ask', 'blocked', 'note', 'check', 'sync'];
// Run by the AI program itself (see crew-terminals.js). These stay silent when anything is wrong,
// and never hold the program up.
const hooks = ['hook', 'hook-end', 'hook-wait', 'hook-ask'];
const [command = 'help', ...rest] = process.argv.slice(2);
const hook = hooks.includes(command);
const fail = message => { if (hook) process.exit(0); console.error(message); process.exit(1); };
if (['help', '--help', '-h'].includes(command)) { console.log(HELP); process.exit(0); }
if (hook) {
  process.on('uncaughtException', () => process.exit(0));
  process.stdin.on('error', () => {});
  process.stdin.resume(); // the message arrives here. It isn't read or passed on.
}
if (!hook && !known.includes(command)) fail('Unknown command.\n\n' + HELP);

const args = {}, words = [];
for (let i = 0; i < rest.length; i++) {
  const option = /^--(with|task|after|agent|report|new|why|level|model)$/.exec(rest[i])?.[1];
  if (option) args[option] = rest[++i] ?? '';
  else words.push(rest[i]);
}
// "buildspace tell Data "use CSV"" means the same with or without --task.
if (['start', 'task', 'revise', 'answer', 'tell', 'retry'].includes(command) && args.task === undefined && words.length > 1 && /\s/.test(words.at(-1))) args.task = words.pop();
const alone = { done: 'report', finish: 'report', checks: 'task' }[command];
if (alone && args[alone] === undefined && words.length) args[alone] = words.splice(0).join(' ');
if (words.length) args.name = words.join(' ');

if (command === 'wait') args.pid = String(process.pid); // so BuildSpace can tell whether anyone still waits

const dir = process.env.BUILDSPACE_LINK;
if (!dir || !existsSync(dir)) fail('This only works in a terminal opened by BuildSpace.');
const id = randomUUID(), file = name => path.join(dir, name + '-' + id + '.json');
try {
  writeFileSync(file('new'), JSON.stringify({ command, args }));
  renameSync(file('new'), file('ask')); // the app never sees half a request
} catch (error) {
  fail('Could not reach BuildSpace (' + error.code + '). If this ran in a sandbox, ask to run it outside the sandbox.');
}
// Making copies, comparing and testing can take a while. The rest answers at once.
const waits = ['hook-wait', 'wait'].includes(command); // for as long as it takes. The app ends it.
const slow = ['start', 'changes', 'done', 'check', 'sync', 'accept', 'merge', 'finish'].includes(command);
const until = waits ? Infinity : Date.now() + (slow ? 120_000 : hook ? 5_000 : 15_000);
const appGone = () => { try { process.kill(+process.env.BUILDSPACE_PID, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
for (let n = 1; !existsSync(file('answer')); n++) {
  if (Date.now() > until) { rmSync(file('ask'), { force: true }); fail('BuildSpace did not answer. Is it still open?'); }
  // The terminal or the app closed, so nothing will ever come.
  if (waits && (!existsSync(dir) || (n % 60 === 0 && appGone()))) process.exit(0);
  await new Promise(resolve => setTimeout(resolve, waits ? 500 : 100));
}
const answer = JSON.parse(readFileSync(file('answer'), 'utf8'));
rmSync(file('answer'), { force: true });
if (!answer.ok) fail(answer.text);
if (command === 'hook-wait') {
  if (!answer.text) process.exit(0);
  process.stderr.write(answer.text, () => process.exit(2)); // Claude Code wakes up and reads this
} else {
  if (answer.text) console.log(command === 'hook-end' ? JSON.stringify({ decision: 'block', reason: answer.text }) : answer.text);
  if (hook) process.exit(0);
}
