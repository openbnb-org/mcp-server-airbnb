import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../test-extension.js', import.meta.url), 'utf8');
const classSource = source.slice(source.indexOf('class MCPTester'), source.indexOf('// Run tests if'));

// Load the real class without invoking the live test runner. Control only its clock.
function harness(child) {
  const timers = new Map();
  const context = vm.createContext({
    console: { log() {} },
    setTimeout(callback, delay) {
      const timer = {};
      timers.set(timer, { callback, delay });
      return timer;
    },
    clearTimeout(timer) { timers.delete(timer); },
  });
  vm.runInContext(classSource + '\nglobalThis.Tester = MCPTester;', context);
  const tester = new context.Tester();
  tester.server = child;
  return {
    tester, timers,
    expireGrace() {
      assert.equal(timers.size, 1);
      const [timer, { callback, delay }] = timers.entries().next().value;
      assert.equal(delay, 5000);
      timers.delete(timer);
      callback();
    },
  };
}

function fakeChild() {
  const child = new EventEmitter();
  Object.assign(child, { pid: 123, exitCode: null, signalCode: null, killed: false, signals: [] });
  child.kill = (signal) => { child.signals.push(signal); child.killed = true; return true; };
  child.finish = (code = 0, signal = null) => {
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
  };
  return child;
}

function assertClean(child, timers) {
  assert.equal(timers.size, 0, 'no shutdown timer remains');
  assert.equal(child.listenerCount('exit'), 0);
  assert.equal(child.listenerCount('error'), 0);
}

test('shutdown without a child is a no-op', async () => {
  const { tester, timers } = harness(null);
  await tester.stopServer();
  assert.equal(timers.size, 0);
});

for (const [label, fields] of [
  ['already exited', { exitCode: 0 }],
  ['already signaled', { signalCode: 'SIGTERM' }],
  ['failed to spawn', { pid: undefined }],
]) {
  test(`shutdown handles a child that ${label}`, { timeout: 1000 }, async () => {
    const child = Object.assign(fakeChild(), fields);
    const { tester, timers } = harness(child);
    await tester.stopServer();
    assert.deepEqual(child.signals, []);
    assertClean(child, timers);
  });
}

test('confirmed exit clears the grace timer and listeners', async () => {
  const child = fakeChild();
  const { tester, timers } = harness(child);
  const stopped = tester.stopServer();
  assert.deepEqual(child.signals, ['SIGTERM']);
  child.finish();
  await stopped;
  assertClean(child, timers);
});

test('listeners and timer are installed before signaling', { timeout: 1000 }, async () => {
  const child = fakeChild();
  child.kill = () => { child.finish(); return true; };
  const { tester, timers } = harness(child);
  await tester.stopServer();
  assertClean(child, timers);
});

test('fallback targets the captured child and awaits confirmed exit', async () => {
  const child = fakeChild();
  const replacement = fakeChild();
  const { tester, timers, expireGrace } = harness(child);
  let settled = false;
  const stopped = tester.stopServer().then(() => { settled = true; });
  tester.server = replacement;
  expireGrace();
  await Promise.resolve();
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(replacement.signals, []);
  assert.equal(settled, false, 'signal delivery does not confirm exit');
  child.finish(null, 'SIGKILL');
  await stopped;
  assertClean(child, timers);
});

test('a previously signaled live child still receives the fallback', async () => {
  const child = fakeChild();
  child.killed = true;
  const { tester, timers, expireGrace } = harness(child);
  const stopped = tester.stopServer();
  expireGrace();
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  child.finish(null, 'SIGKILL');
  await stopped;
  assertClean(child, timers);
});

test('signal errors reject and clean up instead of claiming exit', async () => {
  const child = fakeChild();
  const { tester, timers } = harness(child);
  const stopped = tester.stopServer();
  const rejected = assert.rejects(stopped, /permission denied/);
  child.emit('error', new Error('permission denied'));
  await rejected;
  assertClean(child, timers);
});

for (const failingSignal of ['SIGTERM', 'SIGKILL']) {
  test(`failed ${failingSignal} delivery rejects and cleans up`, async () => {
    const child = fakeChild();
    child.kill = (signal) => signal !== failingSignal;
    const { tester, timers, expireGrace } = harness(child);
    const stopped = tester.stopServer();
    const rejected = assert.rejects(stopped, /Failed to send/);
    if (failingSignal === 'SIGKILL') expireGrace();
    await rejected;
    assertClean(child, timers);
  });
}

// IPC readiness and the controlled grace timer avoid timing-dependent sleeps.
for (const ignoreTerm of [false, true]) {
  test(`real owned child ${ignoreTerm ? 'requires fallback' : 'exits gracefully'}`, { timeout: 5000 }, async (t) => {
    const child = spawn(process.execPath, ['-e', `
      process.on('SIGTERM', () => {
        ${ignoreTerm ? "process.send('term');" : 'process.exit(0);'}
      });
      setInterval(() => {}, 1000);
      process.send('ready');
    `], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
    });
    assert.deepEqual(await once(child, 'message'), ['ready', undefined]);
    const { tester, timers, expireGrace } = harness(child);
    const term = ignoreTerm ? once(child, 'message') : null;
    const stopped = tester.stopServer();
    if (ignoreTerm) {
      await term;
      assert.equal(child.killed, true);
      assert.equal(child.signalCode, null);
      expireGrace();
    }
    await stopped;
    assert.equal(timers.size, 0);
    assert.equal(child.exitCode === 0 || child.signalCode === 'SIGKILL', true);
  });
}
