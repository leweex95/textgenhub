const fs = require('node:fs');
if (process.env.TGH_TEST_CLOCK_OFFSET) {
  const now = Date.now;
  Date.now = () => now() + Number(process.env.TGH_TEST_CLOCK_OFFSET);
}
const rename = fs.renameSync;
fs.renameSync = function (from, to) {
  if (process.env.TGH_TEST_FAULT === 'before-completion-commit' && to === process.env.TEXTGENHUB_CONVERSATIONS) {
    const data = JSON.parse(fs.readFileSync(from, 'utf8'));
    if (Object.values(data.conversations).some(c => Object.values(c.requests).some(r => r.state === 'completed')))
      process.exit(78);
  }
  return rename.call(this, from, to);
};

if (process.env.TGH_TEST_FAULT === 'lock-release-race') {
  const open = fs.openSync;
  let injected = false;
  fs.openSync = function (file, flags, ...args) {
    if (!injected && flags === 'wx' && String(file).includes('.conversation.') && String(file).endsWith('.lock')) {
      injected = true;
      throw Object.assign(new Error('simulated competing owner released'), { code: 'EEXIST' });
    }
    return open.call(this, file, flags, ...args);
  };
}
