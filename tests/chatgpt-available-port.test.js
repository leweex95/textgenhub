const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

describe('ChatGPT debug port allocation', function () {
  let pickAvailablePort, dir, servers;

  before(async function () {
    ({ pickAvailablePort } = await import('../src/textgenhub/webui/chatgpt/lib/available-port.js'));
  });
  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgpt-ports-'));
    servers = [];
  });
  afterEach(async function () {
    for (const server of servers) {
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function listen(port) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
    });
    servers.push(server);
    return server;
  }

  it('skips registered, locked and occupied ports and selects a free port', async function () {
    // Reserve a contiguous range first, so unrelated listeners cannot affect
    // the test setup. Release the inactive ports before probing.
    let range;
    for (let attempt = 0; attempt < 100 && !range; attempt++) {
      const first = await listen(0);
      const start = first.address().port;
      const candidate = [first];
      try {
        if (start > 65532) throw new Error('Port range exceeds limit');
        for (let offset = 1; offset < 4; offset++) candidate.push(await listen(start + offset));
        range = { start, candidate };
      } catch {
        for (const server of candidate) await new Promise((resolve) => server.close(resolve));
      }
    }
    assert.ok(range, 'Could not reserve a contiguous test range');
    const { start, candidate } = range;
    for (const index of [0, 1, 3]) await new Promise((resolve) => candidate[index].close(resolve));
    const sessionsPath = path.join(dir, 'sessions.json');
    const lockPath = `${sessionsPath}.${start + 1}.lock`;
    fs.writeFileSync(lockPath, 'existing lock');
    const sessions = [{ index: 0, debugPort: start }];
    await assert.rejects(pickAvailablePort(sessions, sessionsPath, start, 1), /Unable/);
    await assert.rejects(pickAvailablePort(sessions, sessionsPath, start + 1, 1), /Unable/);
    await assert.rejects(pickAvailablePort(sessions, sessionsPath, start + 2, 1), /Unable/);
    assert.equal(await pickAvailablePort(sessions, sessionsPath, start, 4), start + 3);
    assert.equal(fs.readFileSync(lockPath, 'utf8'), 'existing lock');
    assert.deepEqual(sessions, [{ index: 0, debugPort: start }]);
  });
});
