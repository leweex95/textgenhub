export async function resolve(specifier, context, next) {
  if (specifier === 'puppeteer' && context.parentURL?.endsWith('/gemini/conversation_cli.js'))
    return { url: new URL('./gemini-browser.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
