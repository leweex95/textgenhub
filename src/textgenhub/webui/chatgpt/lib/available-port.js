import fs from 'node:fs';
import net from 'node:net';

function hasAttemptLock(sessionsPath, port) {
  try {
    fs.lstatSync(`${sessionsPath}.${port}.lock`);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function canBind(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

export async function pickAvailablePort(sessions, sessionsPath, startPort = 9222, maxTries = 200) {
  const registered = new Set(sessions.map((session) => Number(session.debugPort)));
  for (let port = startPort; port < startPort + maxTries && port <= 65535; port++) {
    if (port < 1 || registered.has(port) || hasAttemptLock(sessionsPath, port)) continue;
    // A non-HTTP listener also occupies the port. The probe cannot reserve it
    // across the subsequent browser launch.
    if (await canBind(port)) return port;
  }
  throw new Error('Unable to find an available debug port');
}
