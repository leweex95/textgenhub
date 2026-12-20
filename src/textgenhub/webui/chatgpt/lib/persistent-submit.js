// A persistent request is sent once through the enabled Send control.
// Any error after the click remains uncertain and must be reconciled.
export async function clickPersistentSubmit(page, beforeClick = null) {
  const button = await page.waitForSelector(
    'button[data-testid="send-button"]:not([disabled]), button[aria-label="Send"]:not([disabled])',
    { visible: true, timeout: 10000 }
  );
  if (!button) throw new Error('Enabled Send control not found');
  if (beforeClick) await beforeClick();
  await button.click();
}
