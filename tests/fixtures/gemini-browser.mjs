import fs from 'node:fs';
const file = process.env.TGH_GEMINI_TEST_REMOTE;
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = data => fs.writeFileSync(file, JSON.stringify(data));
class Page {
  targetId = Math.random().toString(36);
  address = 'about:blank';
  text = '';
  url() { return this.address; }
  async goto(url) { this.address = url; return { status: () => 200 }; }
  async close() {}
  async waitForSelector() {}
  async $eval() { return process.env.TGH_GEMINI_TEST_PROFILE + '/Default'; }
  async evaluate(fn) {
    if (fn.name !== 'readGeminiDom') return;
    const data = read();
    const id = this.address.split('/').at(-1);
    return { url: data.navigateTo || this.address, turns: data.chats[id] || [],
      generating: !!data.generating && !!data.chats[id]?.length, problem: data.problem || null };
  }
  async $(selector) {
    if (!selector.includes('ql-editor')) return null;
    return { evaluate: async () => this.text, click: async () => {} };
  }
  async createCDPSession() {
    return { send: async (method, params) => { if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: this.targetId } }; this.text = params.text; }, detach: async () => {} };
  }
  keyboard = { press: async () => {
    if (process.env.TGH_GEMINI_TEST_FAULT === 'before-submit') process.exit(76);
    const data = read();
    let id = this.address.split('/').at(-1);
    if (id === 'app') {
      id = (++data.sequence).toString(16).padStart(16, '0');
      this.address = 'https://gemini.google.com/app/' + id;
      data.chats[id] = [];
    }
    data.chats[id].push({ role: 'user', text: this.text },
      { role: 'assistant', text: 'answer:' + this.text, finished: !data.generating });
    data.submissions++;
    write(data);
    if (process.env.TGH_GEMINI_TEST_FAULT === 'after-submit') process.exit(77);
  }};
}
export default { connect: async () => ({
  pages: async () => [], newPage: async () => new Page(), disconnect: async () => {}
}) };
