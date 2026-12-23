import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';

// Evaluate the actual readers without running the live scripts' entry points.
function reader(file, start, end, expression, spawn) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  return vm.runInNewContext(
    `${source.slice(source.indexOf(start), source.indexOf(end))}\n${expression}`,
    { spawn, SERVER_PATH: 'unused', TEST_TIMEOUT: 1000, process,
      console: { log() {} }, setTimeout, clearTimeout },
    { filename: file },
  );
}

const expected = { name: 'München — 東京 🏡' };
const line = (value) => JSON.stringify(value) + '\n';

function child(chunks) {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => { proc.killed = true; };
  proc.stdin = new Writable({
    write(data, encoding, done) {
      const request = JSON.parse(data.toString());
      if (request.method === 'initialize') {
        queueMicrotask(() => proc.stdout.write(line({ id: request.id, result: {} })));
      } else if (request.method === 'tools/call') {
        const bytes = Buffer.from(
          line({ jsonrpc: '2.0', method: 'notification' }) +
          line({ id: request.id, result: { content: [{ text: JSON.stringify(expected) }] } }),
        );
        // Separate writes exercise the stream decoder across data events.
        queueMicrotask(() => {
          for (const chunk of chunks(bytes)) proc.stdout.write(chunk);
        });
      }
      done();
    },
  });
  return proc;
}

const chunkings = {
  unsplit: (bytes) => [bytes],
  'split inside ü': (bytes) => {
    const split = bytes.indexOf(Buffer.from('ü')) + 1;
    return [bytes.subarray(0, split), bytes.subarray(split)];
  },
  'one byte at a time': (bytes) => Array.from(bytes, (byte) => Buffer.from([byte])),
};

for (const [name, chunks] of Object.entries(chunkings)) {
  test(`extension reader preserves UTF-8: ${name}`, async () => {
    const proc = child(chunks);
    const tester = reader('test-extension.js', 'class MCPTester',
      '// Run tests if', 'new MCPTester()', () => proc);
    await tester.startServer();
    const response = await tester.sendRequest('tools/call');
    assert.deepEqual(JSON.parse(response.result.content[0].text), expected);
  });

  test(`amenities reader preserves UTF-8: ${name}`, async () => {
    const proc = child(chunks);
    const call = reader('test-amenities.js', 'function call(',
      'let failures =', 'call', () => proc);
    const response = await call('offline');
    assert.deepEqual(JSON.parse(JSON.stringify(response)), expected);
    assert.equal(proc.killed, true);
  });
}
