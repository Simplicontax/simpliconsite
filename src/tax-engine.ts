// Sources and supported assumptions: ../TAX_CALCULATOR.md
export type TaxYear = 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026;
export type FilingStatus = 'single' | 'joint' | 'head' | 'separate' | 'surviving';
export interface TaxInput {
  year: TaxYear;
  status: FilingStatus;
  younger?: number;
  advance?: number;
  wages: number;
  withheld: number;
  children: number;
  childCreditEligible: boolean;
  selfEmployment?: number;
  otherIncome?: number;
  estimatedPayments?: number;
  otherDependents?: number;
  dependentCreditEligible?: boolean;
  socialSecurityWages?: number;
}

const rates = [0.10, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];
function historical(singleDeduction: number, headDeduction: number, single: number[], head: number[], jointTop: number) {
  const joint = [...single.slice(0, 5).map(n => n * 2), jointTop];
  return {
    deduction: { single: singleDeduction, head: headDeduction, separate: singleDeduction,
      joint: singleDeduction * 2, surviving: singleDeduction * 2 },
    brackets: { single, head, joint, surviving: joint, separate: [...single.slice(0, 5), jointTop / 2] },
  };
}
const wageBase = {2020:137700, 2021:142800, 2022:147000, 2023:160200, 2024:168600, 2025:176100, 2026:184500};
const rules = {
  2020: historical(12400,18650,[9875,40125,85525,163300,207350,518400],[14100,53700,85500,163300,207350,518400],622050),
  2021: historical(12550,18800,[9950,40525,86375,164925,209425,523600],[14200,54200,86350,164900,209400,523600],628300),
  2022: historical(12950,19400,[10275,41775,89075,170050,215950,539900],[14650,55900,89050,170050,215950,539900],647850),
  2023: historical(13850,20800,[11000,44725,95375,182100,231250,578125],[15700,59850,95350,182100,231250,578100],693750),
  2024: historical(14600,21900,[11600,47150,100525,191950,243725,609350],[16550,63100,100500,191950,243700,609350],731200),
  2025: {
    deduction: { single: 15750, joint: 31500, head: 23625, separate: 15750, surviving: 31500 },
    brackets: {
      single: [11925, 48475, 103350, 197300, 250525, 626350],
      joint: [23850, 96950, 206700, 394600, 501050, 751600],
      head: [17000, 64850, 103350, 197300, 250500, 626350],
      separate: [11925, 48475, 103350, 197300, 250525, 375800],
      surviving: [23850, 96950, 206700, 394600, 501050, 751600],
    },
  },
  2026: {
    deduction: { single: 16100, joint: 32200, head: 24150, separate: 16100, surviving: 32200 },
    brackets: {
      single: [12400, 50400, 105700, 201775, 256225, 640600],
      joint: [24800, 100800, 211400, 403550, 512450, 768700],
      head: [17700, 67450, 105700, 201750, 256200, 640600],
      separate: [12400, 50400, 105700, 201775, 256225, 384350],
      surviving: [24800, 100800, 211400, 403550, 512450, 768700],
    },
  },
};

export function calculateTax(input: TaxInput) {
  if (!(input.year in rules) || !(input.status in rules[input.year].deduction)) {
    throw new RangeError('Select a supported tax year and filing status.');
  }
  const { selfEmployment = 0, otherIncome = 0, estimatedPayments = 0, otherDependents = 0, socialSecurityWages = 0 } = input;
  if (![input.wages, input.withheld, selfEmployment, otherIncome, estimatedPayments, socialSecurityWages].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000000)
    || !Number.isInteger(otherDependents) || otherDependents < 0 || otherDependents > 10
    || !Number.isInteger(input.children) || input.children < 0 || input.children > 10) {
    throw new RangeError('Enter amounts from $0 to $1,000,000 and 0–10 children.');
  }
  const rule = rules[input.year];
  const deduction = rule.deduction[input.status];
  const netEarnings = selfEmployment * .9235;
  const seTax = netEarnings < 400 ? 0 : .124 * Math.min(netEarnings, Math.max(0, wageBase[input.year] - socialSecurityWages)) + .029 * netEarnings;
  const seDeduction = seTax / 2;
  const income = input.wages + selfEmployment + otherIncome;
  const adjustedIncome = income - seDeduction;
  const taxableIncome = Math.max(0, adjustedIncome - deduction);
  let grossTax = 0;
  let lower = 0;
  let marginalRate = 0;
  [...rule.brackets[input.status], Infinity].forEach((upper, index) => {
    const portion = Math.max(0, Math.min(taxableIncome, upper) - lower);
    grossTax += portion * rates[index];
    if (portion > 0) marginalRate = rates[index];
    lower = upper;
  });
  // CTC's $400,000 phaseout applies to joint returns only, not surviving spouses.
  const phaseoutStart = input.status === 'joint' ? 400000 : 200000;
  const reduction = Math.ceil(Math.max(0, adjustedIncome - phaseoutStart) / 1000) * 50;
  const expanded = input.year === 2021;
  const younger = input.younger ?? 0;
  const advance = expanded ? input.advance ?? 0 : 0;
  if (expanded && (!Number.isInteger(younger) || younger < 0 || younger > input.children ||
    !Number.isFinite(advance) || advance < 0 || advance > 1000000)) throw new RangeError('Invalid 2021 child credit details');
  const start = ['joint','surviving'].includes(input.status) ? 150000 : input.status === 'head' ? 112500 : 75000;
  const bonus = expanded ? Math.max(0, input.children * 1000 + younger * 600 -
    Math.ceil(Math.max(0, adjustedIncome - start) / 1000) * 50) : 0;
  const baseChildCredit = input.childCreditEligible ? input.children * (input.year >= 2025 ? 2200 : 2000) + bonus : 0;
  const baseDependentCredit = input.dependentCreditEligible ? otherDependents * 500 : 0;
  const combinedCredit = Math.max(0, baseChildCredit + baseDependentCredit - reduction);
  const availableCredit = Math.min(baseChildCredit, combinedCredit);
  const childCredit = expanded ? 0 : Math.min(grossTax, availableCredit);
  const dependentCredit = Math.min(Math.max(0, grossTax - childCredit), Math.max(0, combinedCredit - availableCredit));
  // Basic earned-income ACTC method. The alternative 3+ child method is excluded.
  const cap = input.year === 2020 ? 1400 : input.year === 2022 ? 1500 : input.year === 2023 ? 1600 : 1700;
  const refundableCredit = expanded ? availableCredit : Math.max(0, Math.min(
    availableCredit - childCredit, input.childCreditEligible ? input.children * cap : 0, Math.max(0, input.wages + selfEmployment - seDeduction - 2500) * 0.15,
  ));
  const netTax = grossTax - childCredit - dependentCredit + seTax;
  const balance = input.withheld + estimatedPayments + refundableCredit - advance - netTax;
  return { advance, deduction, taxableIncome, grossTax, childCredit, refundableCredit, netTax, balance,
    seTax, seDeduction, adjustedIncome, dependentCredit, estimatedPayments,
    marginalRate, effectiveRate: income ? netTax / income : 0 };
}
