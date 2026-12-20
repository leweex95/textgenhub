import fs from 'node:fs';
const file = process.env.TGH_TEST_REMOTE;
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = data => fs.writeFileSync(file, JSON.stringify(data));
const pages = [];
class Page {
  constructor(profile) { this.address = 'about:blank'; this.profile = profile; pages.push(this); }
  url() { return this.address; }
  async goto(url) {
    this.address = url;
    return { status: () => read().inaccessible === url.split('/').at(-1) ? 404 : 200 };
  }
  async close() { pages.splice(pages.indexOf(this), 1); }
  async $eval() { return this.profile + '/Default'; }
  async waitForSelector() {}
  async waitForFunction() {}
  async evaluate(fn) {
    if (fn.name === 'readChatOpenBlock') return read().chatBlock || null;
    if (fn.name === 'readComposerText' || String(fn).includes('#prompt-textarea')) return this.composer || '';
    const data = read();
    const id = this.address.split('/').at(-1);
    return { url: data.navigateTo || this.address, turns: data.chats[id] || [],
      generating: !!data.generating, problem: data.problem || null };
  }
}
export async function connectToExistingChrome(options = {}) {
  if (process.env.TGH_TEST_OFFLINE) throw new Error('Disconnected');
  const profile = process.env.TGH_TEST_PROFILE + (options.browserURL?.endsWith('19223') ? '-2' : '');
  return { browser: { pages: async () => pages, newPage: async () => new Page(profile), disconnect: async () => {} } };
}
export const launchControlledChromium = connectToExistingChrome;
export async function ensureLoggedIn() {
  if (read().problem === 'authentication_required')
    throw Object.assign(new Error('Login required'), { name: 'LoginRequiredError' });
}
export async function prepareComposerAndSubmit(page, prompt, _debug, _speed, before) {
  page.composer = prompt;
  if (process.env.TGH_TEST_FAULT === 'composer-failure') throw new Error('Composer unavailable');
  await before();
  if (process.env.TGH_TEST_FAULT === 'before-submit') process.exit(76);
  const data = read();
  let id = page.url().split('/').at(-1);
  if (!id && process.env.TGH_TEST_NEW_ID) {
    id = process.env.TGH_TEST_NEW_ID;
    page.address = 'https://chatgpt.com/c/' + id;
    data.chats[id] = [];
  }
  data.chats[id].push({ role: 'user', text: prompt }, { role: 'assistant', text: 'answer:' + prompt, finished: true });
  data.submissions = (data.submissions || 0) + 1;
  write(data);
  if (process.env.TGH_TEST_FAULT === 'after-submit') process.exit(77);
}
export async function scrapeResponse() { throw new Error('Legacy scraping not supported in fixture'); }
