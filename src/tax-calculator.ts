import { popCoins } from './coins';
import { calculateTax, type FilingStatus, type TaxYear } from './tax-engine';
import '../tax-calculator.css';

const form = document.querySelector<HTMLFormElement>('#taxCalculator');
if (form) {
  const section = document.querySelector<HTMLElement>('#tax-calculator')!;
  // Keep fixed contact shortcuts clear of touch targets in the stacked calculator.
  const workspace = section.querySelector<HTMLElement>('.tax-workspace')!;
  const stacked = matchMedia('(max-width: 720px)');
  function syncContactVisibility() {
    if (!stacked.matches) return;
    const { top, bottom } = workspace.getBoundingClientRect();
    document.body.classList.toggle('calculator-in-view', top < innerHeight && bottom > 0);
  }
  window.addEventListener('scroll', syncContactVisibility, { passive: true });
  window.addEventListener('resize', syncContactVisibility);
  new ResizeObserver(syncContactVisibility).observe(workspace);
  const getInput = (id: string) => form.querySelector<HTMLInputElement>(`#${id}`)!;
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const setText = (key: string, value: string) => {
    section.querySelector<HTMLElement>(`[data-tax="${key}"]`)!.textContent = value;
  };
  const error = section.querySelector<HTMLElement>('#taxError')!;
  const results = section.querySelector<HTMLElement>('.tax-result')!;
  let announceTimer: ReturnType<typeof setTimeout>;
  let previousBalance: number | undefined;
  const amount = section.querySelector<HTMLElement>('[data-tax="amount"]')!;
  let stopCoins: (() => void) | undefined;
  const clearBurst = () => stopCoins?.();
  const defaultError = error.textContent;
  function update(): void {
    if (!form) return;
    const expanded = getInput('taxYear').value === '2021';
    section.querySelector<HTMLElement>('#tax2021')!.hidden = !expanded;
    section.querySelector<HTMLElement>('#advanceRow')!.hidden = !expanded;
    getInput('taxYounger').disabled = getInput('taxAdvance').disabled = !expanded;
    getInput('taxAge').textContent = expanded ? '18' : '17';
    getInput('taxYounger').max = getInput('taxChildren').value || '0';
    error.textContent = expanded && getInput('taxYounger').validity.rangeOverflow
      ? 'The number under 6 cannot exceed your total qualifying children.' : defaultError;
    const valid = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="number"]:enabled'))
      .every((input) => input.validity.valid && input.value !== '');
    error.hidden = valid;
    results.classList.toggle('tax-invalid', !valid);
    clearTimeout(announceTimer);
    if (!valid) {
      clearBurst();
      setText('amount', '—');
      setText('label', 'Check your entries');
      setText('explanation', 'Enter valid amounts to see your estimate.');
      section.querySelector<HTMLElement>('.tax-breakdown')!.hidden = true;
      section.querySelector<HTMLElement>('.tax-rate-grid')!.hidden = true;
      return;
    }
    section.querySelector<HTMLElement>('.tax-breakdown')!.hidden = false;
    section.querySelector<HTMLElement>('.tax-rate-grid')!.hidden = false;
    const result = calculateTax({
      year: Number((form.elements.namedItem('year') as HTMLSelectElement).value) as TaxYear,
      status: (form.elements.namedItem('status') as HTMLSelectElement).value as FilingStatus,
      younger: expanded ? getInput('taxYounger').valueAsNumber : 0,
      advance: expanded ? getInput('taxAdvance').valueAsNumber : 0,
      wages: getInput('taxWages').valueAsNumber,
      withheld: getInput('taxWithheld').valueAsNumber,
      children: getInput('taxChildren').valueAsNumber,
      childCreditEligible: getInput('taxCreditEligible').checked,
      selfEmployment: getInput('taxSelfEmployment').valueAsNumber,
      otherIncome: getInput('taxOtherIncome').valueAsNumber,
      estimatedPayments: getInput('taxPayments').valueAsNumber,
      otherDependents: getInput('taxDependents').valueAsNumber,
      dependentCreditEligible: getInput('taxDependentEligible').checked,
      socialSecurityWages: getInput('taxSocialWages').valueAsNumber,
    });
    // Round for display only; keep precision throughout the calculation.
    const roundedBalance = Math.round(result.balance);
    const owes = roundedBalance < 0;
    const celebrate = previousBalance !== undefined && previousBalance < 0 && roundedBalance > 0;
    if (roundedBalance <= 0) clearBurst();
    if (roundedBalance !== 0) previousBalance = roundedBalance;
    results.classList.toggle('tax-owed', owes);
    results.classList.toggle('tax-even', roundedBalance === 0);
    const label = owes ? 'Estimated federal balance due' : roundedBalance > 0 ? 'Estimated federal refund' : 'Estimated federal balance';
    setText('label', label);
    setText('amount', money.format(Math.abs(roundedBalance)));
    if (celebrate) stopCoins = popCoins(amount);
    setText('advance', money.format(result.advance));
    setText('explanation', owes ? 'Your withholding may not cover your estimated federal income tax.'
      : roundedBalance > 0 ? 'Based on your entries and the assumptions below. Additional credits may change your refund.'
      : 'Your estimated payments and federal income tax are balanced.');
    setText('year', (form.elements.namedItem('year') as HTMLSelectElement).value);
    for (const key of ['deduction', 'taxableIncome', 'grossTax', 'childCredit', 'refundableCredit', 'netTax', 'seTax', 'seDeduction', 'adjustedIncome', 'dependentCredit', 'estimatedPayments'] as const) {
      setText(key, money.format(result[key]));
    }
    setText('withheld', money.format(getInput('taxWithheld').valueAsNumber));
    setText('marginalRate', `${Math.round(result.marginalRate * 100)}%`);
    setText('effectiveRate', `${(result.effectiveRate * 100).toFixed(1)}%`);
    const credit = getInput('taxCreditEligible');
    credit.disabled = getInput('taxChildren').valueAsNumber === 0;
    getInput('taxDependentEligible').disabled = getInput('taxDependents').valueAsNumber === 0;
    const wages = getInput('taxWages').valueAsNumber;
    const withheld = getInput('taxWithheld').valueAsNumber;
    (form.elements.namedItem('wageRange') as HTMLInputElement).value = String(Math.min(wages, 250000));
    (form.elements.namedItem('withheldRange') as HTMLInputElement).value = String(Math.min(withheld, 60000));
    section.querySelector<HTMLElement>('#taxRangeNote')!.hidden = wages <= 250000 && withheld <= 60000;
    section.querySelector<HTMLElement>('#taxCreditNote')!.hidden = getInput('taxChildren').valueAsNumber === 0;
    announceTimer = setTimeout(() => setText('announcement', `${label}: ${money.format(Math.abs(roundedBalance))}`), 500);
  }
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('input', (event) => {
    const input = event.target as HTMLInputElement;
    if (input.name === 'wageRange') getInput('taxWages').value = input.value;
    if (input.name === 'withheldRange') getInput('taxWithheld').value = input.value;
    update();
  });
  form.addEventListener('change', update);
  form.addEventListener('reset', () => {
    previousBalance = undefined;
    clearBurst();
    setTimeout(update, 0);
  });
  form.querySelectorAll<HTMLButtonElement>('[data-tax-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = getInput(button.dataset.taxStep!);
      const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
      input.value = String(Math.max(Number(input.min), Math.min(Number(input.max), Math.round(current) + Number(button.dataset.delta))));
      update();
    });
  });
  update();
}
