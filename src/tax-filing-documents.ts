type FilingDocument = { name: string; description: string; pdf?: string; pdfLabel?: string };

const forms: (FilingDocument & { topics: string[] })[] = [
  { topics: ['employment'], name: 'Form W-2', description: 'Wage statements from each employer.', pdf: 'fw2.pdf' },
  { topics: ['capital_gains'], name: 'Form 1099-B', description: 'Brokerage statements, cost basis, and investment sale records.', pdf: 'f1099b.pdf' },
  { topics: ['property'], name: 'Form 1098', description: 'Mortgage interest statements and property tax records, if applicable.', pdf: 'f1098.pdf' },
  { topics: ['property'], name: 'Form 1099-S', description: 'Closing statements and Form 1099-S if you sold real estate.', pdf: 'f1099s.pdf' },
  { topics: ['rental'], name: 'Schedule E and rental records', description: 'Rental income, expenses, and prior depreciation records.', pdf: 'f1040se.pdf' },
  { topics: ['self_employment'], name: 'Form 1099-NEC and business records', description: 'Any 1099-NEC or 1099-K received, plus income and expense records.', pdf: 'f1099nec.pdf' },
  { topics: ['interest_dividends'], name: 'Form 1099-INT', description: 'Interest statements from banks or other payers.', pdf: 'f1099int.pdf' },
  { topics: ['interest_dividends'], name: 'Form 1099-DIV', description: 'Dividend statements from your broker or other payers.', pdf: 'f1099div.pdf' },
  { topics: ['retirement'], name: 'Form 1099-R or SSA-1099', description: 'Retirement distribution and Social Security benefit statements, as applicable.', pdf: 'f1099r.pdf', pdfLabel: 'Form 1099-R PDF' },
  { topics: ['digital_assets'], name: 'Form 1099-DA and transaction records', description: 'Any Form 1099-DA you received, plus exchange and wallet transaction history.', pdf: 'f1099da.pdf' },
  { topics: ['foreign_activity'], name: 'Foreign income and account records', description: 'Foreign payslips, tax statements, or account records that apply to your filing.' },
  { topics: ['dependents'], name: 'Dependent records', description: 'Gather the records for anyone you plan to claim as a dependent.' },
  { topics: ['unemployment', 'state_refund'], name: 'Form 1099-G', description: 'Government statements for unemployment compensation or a state or local tax refund.', pdf: 'f1099g.pdf' },
  { topics: ['disability_benefits'], name: 'Disability or paid leave statements', description: 'Gather the benefit statements your payer issued.' },
  { topics: ['gambling'], name: 'Form W-2G and prize records', description: 'Forms or statements showing winnings, prizes, and any tax withheld.', pdf: 'fw2g.pdf' },
  { topics: ['cancelled_debt'], name: 'Form 1099-C', description: 'Any cancellation-of-debt statement you received.', pdf: 'f1099c.pdf' },
  { topics: ['estimated_payments'], name: 'Estimated payment records', description: 'Payment confirmations, amounts, and dates, including any prior refund you applied.', pdf: 'f1040es.pdf' },
];

export function filingDocuments(answers: Record<string, boolean>): FilingDocument[] {
  return [
    { name: 'Prior-year tax return', description: 'Have a copy ready if you filed last year.' },
    ...forms.filter(form => form.topics.some(topic => answers[topic])),
  ];
}
