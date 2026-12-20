import path from 'node:path';

export function sessionsPath() {
  if (process.env.TEXTGENHUB_SESSIONS_FILE) return path.resolve(process.env.TEXTGENHUB_SESSIONS_FILE);
  return process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE, 'AppData', 'Local'), 'textgenhub', 'sessions.json')
    : path.join(process.env.HOME || '/tmp', '.local', 'share', 'textgenhub', 'sessions.json');
}
export function selectSession(data, index) {
  const sessions = data.sessions || [];
  const target = index ?? data.metadata?.last_active_session_index ?? data.default_session ?? sessions[0]?.index;
  const session = sessions.find(item => item.index === target);
  if (!session || !Number.isInteger(session.debugPort) || session.debugPort < 1 || session.debugPort > 65535 ||
      typeof session.userDataDir !== 'string' || !session.userDataDir)
    throw new Error('Session not found or missing browser configuration; run textgenhub sessions list');
  return session;
}
