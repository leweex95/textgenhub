import { randomUUID } from 'node:crypto';

export function conversationIdFrom(value) {
  try {
    const url = new URL(value.includes('://') ? value : `https://chatgpt.com/c/${value}`);
    const match = url.pathname.match(/^\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      ['chatgpt.com', 'chat.openai.com'].includes(url.hostname.toLowerCase()) ? match?.[1]?.toLowerCase() || null : null;
  } catch { return null; }
}

export function createHandle(registry, session = 0) {
  const handle = randomUUID();
  registry.conversations[handle] = { handle, conversationId: null, conversationUrl: null, session, connected: true, requests: {}, createdAt: new Date().toISOString() };
  return registry.conversations[handle];
}

export function attachHandle(registry, value, session = 0) {
  const conversationId = conversationIdFrom(value);
  if (!conversationId) throw new Error('A ChatGPT conversation URL or UUID is required');
  const handle = randomUUID();
  registry.conversations[handle] = { handle, conversationId, conversationUrl: `https://chatgpt.com/c/${conversationId}`, session, connected: true, requests: {}, createdAt: new Date().toISOString() };
  return registry.conversations[handle];
}

export function beginRequest(item, requestId, initialCount) {
  if (!requestId) throw new Error('Request ID is required');
  const prior = item.requests[requestId];
  if (prior) throw new Error(prior.status === 'uncertain' ? 'Request outcome is uncertain; refusing replay' : 'Request ID already exists; refusing replay');
  if (Object.values(item.requests).some(r => ['submitted', 'uncertain'].includes(r.status))) throw new Error('Conversation has an outstanding request');
  item.requests[requestId] = { status: 'uncertain', submittedAt: new Date().toISOString(), initialCount };
  return item.requests[requestId];
}

export function assertIdentity(item, actualId) {
  if (item.conversationId && actualId !== item.conversationId) throw new Error('Active conversation identity does not match the addressed conversation');
  return true;
}

export function snapshotMatchesIdentity(item, url) {
  return item.conversationId ? conversationIdFrom(url) === item.conversationId : url === 'https://chatgpt.com/';
}
