import assert from 'node:assert/strict';

export async function choose(trigger, value, search) {
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  const picker = trigger.locator('..');
  if (search !== undefined) await picker.getByRole('combobox').fill(search);
  await picker.getByRole('option').and(picker.locator(`[data-value=${JSON.stringify(value)}]`)).click();
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
}
