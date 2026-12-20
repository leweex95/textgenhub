// Dispatch once to the verified enabled control, without relying on screen coordinates.
// Any error after the journal boundary remains uncertain and must be reconciled.
export async function clickPersistentSubmit(page, beforeClick = null) {
  const button = await page.waitForSelector(
    'button[data-testid="send-button"]:not([disabled]), button[aria-label="Send"]:not([disabled])',
    { visible: true, timeout: 10000 }
  );
  if (!button) throw new Error('Enabled Send control not found');
  if (beforeClick) await beforeClick();
  const clicked = await button.evaluate(el => {
    if (!el.isConnected || el.disabled || !el.getClientRects().length) return false;
    el.click();
    return true;
  });
  if (!clicked) throw new Error('Enabled Send control not found');
}
