// Run: node tests/tax-calculator.cjs. Set TAX_PLAYWRIGHT_MODULE to an existing Playwright package.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

(async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/tax-engine.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
  const { calculateTax } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
  const base = { year: 2026, status: 'single', wages: 65000, withheld: 8000, children: 0, childCreditEligible: false };
  const calc = (overrides = {}) => calculateTax({ ...base, ...overrides });
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < .001, `${actual} != ${expected}`);
  close(calc().grossTax, 5620);
  close(calc().balance, 2380);
  close(calc({ otherIncome: 1000 }).balance, 2260);
  close(calc({ estimatedPayments: 1000 }).balance, 3380);
  close(calc({ otherDependents: 1, dependentCreditEligible: true }).dependentCredit, 500);
  close(calc({ otherDependents: 1, dependentCreditEligible: true }).balance, 2880);
  close(calc({ selfEmployment: 10000 }).seTax, 1412.955);
  close(calc({ selfEmployment: 10000, socialSecurityWages: 184500 }).seTax, 267.815);
  close(calc({ selfEmployment: 400 }).seTax, 0);
  close(calc({ year: 2025, selfEmployment: 10000, socialSecurityWages: 176100 }).seTax, 267.815);
  close(calc({ year: 2025 }).grossTax, 5749);
  close(calc({ year: 2025 }).balance, 2251);
  close(calc({ status: 'joint', wages: 100000 }).grossTax, 7640);
  close(calc({ status: 'head', wages: 50000 }).grossTax, 2748);
  close(calc({ wages: 0, withheld: 0 }).balance, 0);
  close(calc({ wages: 16100, withheld: 0 }).grossTax, 0);
  close(calc({ wages: 28500 }).grossTax, 1240);
  close(calc({ wages: 66500 }).grossTax, 5800);
  close(calc({ wages: 66501 }).grossTax, 5800.22);
  close(calc({ wages: 65000, withheld: 0 }).balance, -5620);
  close(calc({ wages: 20000, children: 1, childCreditEligible: true }).refundableCredit, 1700);
  close(calc({ wages: 5000, children: 1, childCreditEligible: true }).refundableCredit, 375);
  close(calc({ wages: 2500, children: 1, childCreditEligible: true }).refundableCredit, 0);
  close(calc({ wages: 65000, children: 2, childCreditEligible: true }).childCredit, 4400);
  close(calc({ wages: 65000, children: 2 }).childCredit, 0);
  close(calc({ wages: 200000, children: 1, childCreditEligible: true }).childCredit, 2200);
  close(calc({ wages: 200001, children: 1, childCreditEligible: true }).childCredit, 2150);
  close(calc({ wages: 244000, children: 1, childCreditEligible: true }).childCredit, 0);
  close(calc({ status: 'joint', wages: 400001, children: 1, childCreditEligible: true }).childCredit, 2150);
  close(calc({ status: 'surviving', wages: 244000, children: 1, childCreditEligible: true }).childCredit, 0);
  for (const status of ['single', 'joint', 'head', 'separate', 'surviving']) {
    for (const year of [2025, 2026]) {
      const result = calc({ status, year, wages: 1000000, withheld: 0, children: 10, childCreditEligible: true });
      assert.ok(Number.isFinite(result.balance));
      close(result.marginalRate, .37);
      close(result.childCredit, 0);
    }
  }
  assert.ok(calc({ status: 'separate', wages: 600000 }).grossTax > calc({ status: 'single', wages: 600000 }).grossTax);
  for (const bad of [{ wages: -1 }, { wages: NaN }, { wages: Infinity }, { wages: 1000001 }, { children: 1.5 }, { children: 11 }, { withheld: -1 }]) {
    assert.throws(() => calc(bad), RangeError);
  }
  console.log('PASS: federal brackets, both years, all statuses, refund/balance, CTC phaseout and ACTC caps, invalid inputs.');

  if (!process.env.TAX_PLAYWRIGHT_MODULE) return;
  const { chromium } = require(process.env.TAX_PLAYWRIGHT_MODULE);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Keep the browser test local; no backend or third-party requests.
    await page.route('**/*', (route) => route.request().url().startsWith('http://127.0.0.1:5173/') ? route.continue() : route.abort());
    await page.goto('http://127.0.0.1:5173/');
    const amount = page.locator('[data-tax="amount"]');
    await amount.filter({ hasText: '$2,380' }).waitFor();
    await page.locator('#tax-calculator').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'outputs/tax-calculator-desktop.png', fullPage: false });
    await page.locator('#taxWithheld').fill('0');
    assert.equal(await page.locator('[data-tax="label"]').textContent(), 'Estimated federal balance due');
    assert.equal(await amount.textContent(), '$5,620');
    await page.locator('#taxWages').fill('-1');
    assert.ok(await page.locator('#taxError').isVisible());
    assert.equal(await amount.textContent(), '—');
    assert.ok(await page.locator('.tax-breakdown').isHidden());
    await page.locator('#taxWages').fill('');
    assert.ok(await page.locator('#taxError').isVisible());
    await page.locator('#taxWages').fill('5000');
    await page.locator('#taxChildren').fill('1');
    await page.locator('#taxCreditEligible').check();
    assert.equal(await amount.textContent(), '$375');
    await page.locator('#taxCreditEligible').uncheck();
    assert.equal(await amount.textContent(), '$0');
    await page.locator('#taxChildren').fill('1.5');
    assert.ok(await page.locator('#taxError').isVisible());
    await page.getByRole('button', { name: 'Reset' }).click();
    await amount.filter({ hasText: '$2,380' }).waitFor();
    assert.equal(await page.locator('#taxWages').inputValue(), '65000');
    await page.locator('#taxYear').selectOption('2025');
    assert.equal(await amount.textContent(), '$2,251');
    await page.locator('#taxStatus').selectOption('joint');
    assert.equal(await page.locator('[data-tax="deduction"]').textContent(), '$31,500');
    await page.getByRole('button', { name: 'Increase annual wages by 1,000 dollars', exact: true }).click();
    assert.equal(await page.locator('#taxWages').inputValue(), '66000');
    await page.locator('#taxWages').fill('300000');
    assert.ok(await page.locator('#taxRangeNote').isVisible());
    assert.equal(await page.locator('#taxWages').inputValue(), '300000');
    const slider = page.locator('[name="wageRange"]');
    await slider.focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#taxWages').inputValue(), '249500');
    await page.locator('#taxWithheld').fill('1000001');
    assert.ok(await page.locator('#taxError').isVisible());
    await page.getByRole('button', { name: 'Reset' }).click();
    await amount.filter({ hasText: '$2,380' }).waitFor();
    assert.ok(await page.locator('#taxCreditEligible').isDisabled());
    await page.locator('.tax-breakdown summary').click();
    assert.ok(await page.locator('[data-tax="deduction"]').isHidden());
    await page.locator('.tax-breakdown summary').click();
    assert.ok(await page.locator('[data-tax="deduction"]').isVisible());
    for (const width of [1440, 960, 768, 720, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      const bounds = await page.locator('.tax-workspace').boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, `calculator fits width ${width}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no page overflow at ${width}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#tax-calculator').screenshot({ path: 'outputs/tax-calculator-mobile.png' });
    await page.getByRole('button', { name: 'Open navigation' }).click();
    assert.equal(await page.locator('#menuToggle').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(errors, []);
    console.log('PASS: browser interactions, invalid/stale result handling, reset, eligibility, slider keyboard controls, breakdown, existing mobile navigation, six responsive widths, no runtime errors.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
