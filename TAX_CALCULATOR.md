# Local homepage tax calculator

## Expanded inputs and motion

The homepage now also accepts self-employment net profit, other ordinary income, estimated federal payments and other qualifying dependents with eligibility confirmation. Enter Social Security wages (W-2 Box 3) for the person reporting self-employment profit. Self-employment tax uses 92.35% of profit, the $400 net-earnings threshold, the 2025/2026 wage caps and a deduction for half of that tax. The estimate assumes one self-employed person, including on joint returns. QBI deductions, EITC and additional Medicare tax remain excluded. These expanded inputs supersede the W-2-only scope below.

References include [IRS Publication 505](https://www.irs.gov/publications/p505), [Schedule SE](https://www.irs.gov/pub/irs-pdf/f1040sse.pdf), and [Credit for Other Dependents](https://www.irs.gov/credits-deductions/individuals/child-tax-credit-and-credit-for-other-dependents).

Each balance-due to refund transition launches gold coins on a viewport canvas for three seconds. Content fades near both viewport edges. Reduced motion disables these effects.

Added below the existing trust strip in `index.html`. Existing sections and shared styles are preserved. No backend, storage, tracking or network submission is used by the calculator.

## Preview locally

Use `npm install` (or your existing package manager), then `npm run dev -- --host 127.0.0.1`. Open http://127.0.0.1:5173/#tax-calculator. Build locally with `npm run build`. Do not run the deployment scripts to preview.

## Supported calculation

2020 through 2026 US federal ordinary income tax for W-2 wages, five filing statuses, standard deduction, optional Child Tax Credit and basic earned-income Additional Child Tax Credit. For 2025–26, CTC is $2,200 per eligible child, with a $1,700 per-child refundable cap. Phaseout is $50 for each started $1,000 over $400,000 for joint filers or $200,000 for other statuses. ACTC is limited to the unused child credit, the refundable per-child cap, and 15% of earned income above $2,500.

Assumes US residents under 65, not blind, not another taxpayer's dependent, eligible for their selected filing status and the standard deduction. For separate returns, assumes the spouse does not itemize. Enter combined full-year Box 1 wages and Box 2 withholding for a joint return; wages already exclude pre-tax payroll deductions. Child credits require explicit eligibility confirmation.

Excludes EITC, other credits, itemized/additional deductions (including senior, tips, overtime, charitable and auto-loan deductions), other income, state/local tax, AMT, additional Medicare tax, penalties and the alternative ACTC method for 3+ children. High-income and complex returns need specialist review. Computation uses progressive rate schedules rather than the tax-table bands used on some actual returns. Amounts are rounded for display only.

Historical calculations use annual IRS rate schedules and SSA wage bases. The 2021 estimate assumes full refundability, counts children through age 17, and deducts advance payments without repayment protection. Pandemic relief, unemployment exclusions and prior-year earnings elections are excluded.

## Official references

- [IRS Revenue Procedure 2025-32, in Bulletin 2025-45](https://www.irs.gov/irb/2025-45_IRB): 2026 rate tables, standard deductions, child credit amounts; also documents amended 2025 standard deductions.
- [IRS 2025 federal rates and brackets](https://www.irs.gov/filing/federal-income-tax-rates-and-brackets).
- [IRS Publication 501](https://www.irs.gov/publications/p501): standard deduction eligibility.
- [IRS Child Tax Credit](https://www.irs.gov/credits-deductions/individuals/child-tax-credit).
- [Schedule 8812 instructions](https://www.irs.gov/instructions/i1040s8): child credit phaseout and ACTC rules.

## Validation

`node tests/tax-calculator.cjs` runs independent numerical cases for both years and all statuses, bracket boundaries, refund/balance-due cases, phaseout thresholds, refundable credit caps and invalid input.

For browser tests, run the local Vite server on port 5173 and set `TAX_PLAYWRIGHT_MODULE` to an installed Playwright package, then run the same test. Browser tests use installed Chrome, block non-local requests, check inputs, reset, sliders, eligibility and six responsive widths, and save screenshots under `outputs/`.

No Git commits, pushes or deployments are needed for this change.
