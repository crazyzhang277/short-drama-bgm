'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

test('rpc-bridge responds to ping, app:info, models:status, batch:inspect and unknown method over stdio', async () => {
  const script = path.resolve(__dirname, '..', 'desktop', 'backend', 'rpc-bridge.js');
  const child = spawn(process.execPath, [script], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, BGM_APP_VERSION: '0.5.0-test' },
  });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let readyFrame = null;
  let resolveReady;
  const readyPromise = new Promise((resolve) => { resolveReady = resolve; });

  rl.on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.method === 'ready') {
      readyFrame = frame;
      resolveReady(frame);
      return;
    }
    if (frame.id && pending.has(frame.id)) {
      const { resolve } = pending.get(frame.id);
      pending.delete(frame.id);
      resolve(frame);
    }
  });

  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 10000);
    pending.set(id, {
      resolve: (frame) => {
        clearTimeout(timer);
        resolve(frame);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  try {
    await readyPromise;
    assert.equal(readyFrame.params.version, '0.5.0-test');

    const ping = await call(1, 'ping');
    assert.equal(ping.result.pong, true);
    assert.equal(ping.result.version, '0.5.0-test');

    const info = await call(2, 'app:info');
    assert.equal(info.result.version, '0.5.0-test');
    assert.ok(info.result.defaults);

    const models = await call(3, 'models:status');
    assert.ok(models.result.whisper);
    assert.ok(models.result.vocal);
    assert.ok(models.result.semantic);

    const inspect = await call(4, 'batch:inspect', { preflightEnabled: false });
    assert.ok(Array.isArray(inspect.result.rows));

    const bad = await call(5, 'does:not:exist');
    assert.equal(bad.error.code, -32601);

    const shut = await call(6, 'shutdown');
    assert.equal(shut.result.ok, true);
  } finally {
    rl.close();
    child.kill();
  }
});
