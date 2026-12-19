// Test-only substitution at the browser adapter boundary. The CLI, registry,
// locks and lifecycle run unchanged in separate Node processes.
export async function resolve(specifier, context, next) {
  if (specifier === './lib/index.js' && context.parentURL?.endsWith('/conversation_cli.js'))
    return { url: new URL('./fake-browser.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
