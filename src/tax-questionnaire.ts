import type { SupabaseClient } from '@supabase/supabase-js';
import { filingDocuments } from './tax-filing-documents';

export const questions = {
  1: {
    employment: 'Did you earn wages, a salary, or tips from an employer?',
    capital_gains: 'Did you have capital gains or losses, including from selling investments or assets?',
    property: 'Did you own, buy, or sell a home or other real estate?',
    rental: 'Did you receive rental income?',
    self_employment: 'Did you earn income from a business, freelance work, or gig work?',
    interest_dividends: 'Did you receive interest or dividends?',
    retirement: 'Did you receive Social Security, pension, or retirement income?',
    digital_assets: 'Did you receive, sell, or exchange cryptocurrency or other digital assets?',
    foreign_activity: 'Did you live or work abroad or have foreign income, accounts, or assets?',
    dependents: 'Do you have a child or another person you may claim as a dependent?',
  },
  2: {
    unemployment: 'Did you receive unemployment compensation?',
    state_refund: 'Did you receive a state or local income tax refund?',
    disability_benefits: 'Did you receive disability or paid family leave benefits?',
    gambling: 'Did you receive gambling winnings or prizes?',
    cancelled_debt: 'Did a lender cancel or forgive any of your debt?',
    estimated_payments: 'Did you make estimated tax payments or apply a prior refund to this tax year?',
  },
} as const;

type AnswerLevel = keyof typeof questions;
const icons: Record<keyof typeof questions[1] | keyof typeof questions[2], string> = {
  employment: 'M8 7V4h8v3M3 7h18v13H3zM3 12q9 4 18 0M12 13v3',
  capital_gains: 'M3 4v16h18M6 15l5-6 4 3 6-7m-6 0h6v6',
  property: 'M2 11l10-8 10 8M5 9v12h5v-7h4v7h5V9',
  rental: 'M12 9a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 9h10v4m-4-4v3',
  self_employment: 'M4 10V5h16v5M2 10l2-5h16l2 5q-2 5-5 1-2 4-5 0-3 4-5 0-3 4-5-1M4 13v7h16v-7m-10 7v-5h4v5',
  interest_dividends: 'M5 19 19 5M10 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M20 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  retirement: 'M12 21V11Q3 12 3 4q9 0 9 7M12 16q0-8 9-8 0 8-9 8M6 21h12',
  digital_assets: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10',
  foreign_activity: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  dependents: 'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M2 20q0-6 7-6t7 6M16 5q6 3 0 6m2 4q4 1 4 5',
  unemployment: 'M4 6h16v15H4zM8 3v6m8-6v6M4 11h16M9 16h6',
  state_refund: 'M8 4 3 9l5 5M3 9h12a5 5 0 0 1 0 10H9',
  disability_benefits: 'M12 21 4 13C-3 5 8 0 12 7c4-7 15-2 8 6zM9 12h6m-3-3v6',
  gambling: 'M6 3h12v6a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7M12 15v6m-5 0h10',
  cancelled_debt: 'M5 3h14v18H5zM9 8h6m-6 5 2 2 4-4',
  estimated_payments: 'M5 2h14v20H5zM8 6h8v3H8zM9 13h.5m5 0h.5M9 17h.5m5 0h.5',
};
type Answers = Record<string, boolean>;
type BankMethod = 'direct_deposit' | 'later';
type AnswerState = { answers: Answers; pending: Map<string, Promise<void>>; failed: Set<string> };
type QuestionnaireSession = {
  clientId: string;
  levels: Record<AnswerLevel, AnswerState>;
  visibleLevel: number;
  loaded: boolean;
  submitted: boolean;
  ticketId: string | null;
};
type Navigation = {
  showWorkspace: () => void;
  openTicket: (ticketId: string) => Promise<void>;
  notifyTeam: (ticketId: string) => Promise<unknown>;
};

const answerLevels = [1, 2] as const;

export function wireTaxQuestionnaire(client: SupabaseClient | null, navigation: Navigation) {
  if (!client && !import.meta.env.DEV) throw new Error('Questionnaire service required.');
  const previewKey = 'simplicon.filing.preview.' + (new URLSearchParams(location.search).get('case') || 'demo');
  const preview = {
    level_one_answers: {} as Answers, level_two_answers: {} as Answers,
    level_one_completed_at: false, level_two_completed_at: false,
    bank_method: null as BankMethod | null, submitted_at: false, ticket_id: null,
  };
  function persistPreview() {
    sessionStorage.setItem(previewKey, JSON.stringify(preview));
  }
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const page = get<HTMLElement>('filingQuestionnaire');
  const workspace = get<HTMLElement>('portalApp');
  const stages = [
    get<HTMLElement>('filingLevelOne'), get<HTMLElement>('filingLevelTwo'),
    get<HTMLElement>('filingLevelThree'), get<HTMLElement>('filingLevelFour'),
  ];
  const forms = {
    1: get<HTMLFormElement>('filingLevelOneForm'),
    2: get<HTMLFormElement>('filingLevelTwoForm'),
  };
  const bankForm = get<HTMLFormElement>('filingBankForm');
  const bankFields = bankForm.querySelector<HTMLFieldSetElement>('fieldset')!;
  const method = bankForm.elements.namedItem('method') as HTMLSelectElement;
  const submitForm = get<HTMLFormElement>('filingSubmitForm');
  const taxYear = submitForm.elements.namedItem('taxYear') as HTMLInputElement;
  taxYear.max = String(new Date().getFullYear());
  const errorMessage = get<HTMLElement>('filingQuestionnaireError');
  const retry = get<HTMLButtonElement>('retryFilingQuestionnaire');
  const leave = get<HTMLButtonElement>('leaveFilingQuestionnaire');
  const receipt = get<HTMLElement>('filingReceipt');
  const ticketButton = get<HTMLButtonElement>('openFilingTicket');
  const documentList = get<HTMLUListElement>('filingDocumentList');
  if (!client) {
    leave.classList.add('hidden');
    receipt.querySelector('p')!.textContent = 'Preview complete. No ticket or email was sent.';
    ticketButton.textContent = 'Review answers';
    bankForm.previousElementSibling!.querySelector('p')!.textContent =
      'Use sample details or choose Provide later. This preview discards bank numbers.';
  }
  const steps = [...page.querySelectorAll<HTMLButtonElement>('.filing-steps button')];
  function highlightStep(index: number): void {
    if (steps[index].hasAttribute('aria-current')) return;
    for (const step of steps) step.removeAttribute('aria-current');
    steps[index].setAttribute('aria-current', 'step');
  }
  window.addEventListener('scroll', () => {
    if (!session?.loaded || session.submitted || session.visibleLevel === 1) return;
    const threshold = Math.max(140, window.innerHeight * .35);
    let index = session.visibleLevel - 1;
    while (index > 0 && stages[index].getBoundingClientRect().top > threshold) index--;
    highlightStep(index);
  }, { passive: true });
  for (const [index, step] of steps.entries()) {
    step.addEventListener('click', () => {
      if (session?.loaded && !busy && index < session.visibleLevel) showStage(session.visibleLevel, true, index + 1);
    });
  }

  function updateCount(level: AnswerLevel): void {
    const total = Object.keys(questions[level]).length;
    const count = forms[level].querySelectorAll('input:checked').length;
    const meter = get(`filingCount${level}`);
    meter.textContent = `${count} of ${total} answered`;
    meter.style.setProperty('--answered', `${100 * count / total}%`);
  }

  for (const level of answerLevels) {
    const container = forms[level].firstElementChild!;
    stages[level - 1].querySelector('.filing-questionnaire-intro')!.insertAdjacentHTML('beforeend',
      `<div class="filing-count" id="filingCount${level}" role="status"></div>`);
    container.innerHTML = Object.entries(questions[level]).map(([id, question]) => `
      <div class="filing-questionnaire-row" role="radiogroup" aria-required="true" aria-labelledby="filingQuestion-${id}">
        <p id="filingQuestion-${id}"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[id as keyof typeof icons]}"/></svg>${question}</p>
        <div class="filing-questionnaire-options">
          <label class="filing-questionnaire-choice"><input type="radio" name="${id}" value="yes" required><span>Yes</span></label>
          <label class="filing-questionnaire-choice"><input type="radio" name="${id}" value="no" required><span>No</span></label>
        </div>
      </div>`).join('');
  }

  let session: QuestionnaireSession | undefined;
  let busy = false;
  let retryTimer: number | undefined;

  function report(message: string, parent: HTMLElement): void {
    parent.append(errorMessage);
    errorMessage.textContent = message;
  }

  function syncControls(): void {
    const disabled = busy || !session?.loaded || session.submitted;
    for (const form of [...Object.values(forms), bankForm, submitForm]) {
      for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button[type=submit]')) {
        control.disabled = disabled;
      }
    }
    bankFields.hidden = method.value !== 'direct_deposit';
    bankFields.classList.toggle('hidden', bankFields.hidden);
    bankFields.disabled = disabled || bankFields.hidden;
    leave.disabled = busy;
    ticketButton.disabled = busy || Boolean(client && !session?.ticketId);
  }

  function showStage(visibleLevel: number, animate: boolean, targetLevel = visibleLevel): void {
    for (const level of answerLevels) updateCount(level);
    for (const [index, step] of steps.entries()) {
      step.disabled = index >= visibleLevel;
      step.classList.toggle('complete', index + 1 < visibleLevel);
    }
    highlightStep(targetLevel - 1);
    for (const [index, stage] of stages.entries()) stage.classList.toggle('hidden', index >= visibleLevel);
    receipt.classList.add('hidden');
    const stage = stages[targetLevel - 1];
    stage.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true });
    const smooth = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    stage.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
  }

  function showReceipt(): void {
    for (const stage of stages) stage.classList.add('hidden');
    receipt.classList.remove('hidden');
    report('', receipt);
    window.scrollTo(0, 0);
    get('filingReceiptTitle').focus({ preventScroll: true });
  }

  function renderDocuments(current: QuestionnaireSession): void {
    const documents = filingDocuments({ ...current.levels[1].answers, ...current.levels[2].answers });
    documentList.replaceChildren(...documents.map(item => {
      const row = document.createElement('li');
      const copy = document.createElement('div');
      const name = document.createElement('strong');
      const description = document.createElement('p');
      name.textContent = item.name;
      description.textContent = item.description;
      copy.append(name, description);
      row.append(copy);
      if (item.pdf) {
        const pdf = document.createElement('a');
        pdf.href = `https://www.irs.gov/pub/irs-pdf/${item.pdf}`;
        pdf.target = '_blank';
        pdf.rel = 'noopener noreferrer';
        pdf.textContent = item.pdfLabel ?? 'IRS reference PDF';
        pdf.setAttribute('aria-label', `${item.pdfLabel ?? 'IRS reference PDF'} for ${item.name}`);
        row.append(pdf);
      }
      return row;
    }));
  }

  function setBankMethod(saved: BankMethod | null): void {
    bankForm.reset();
    method.querySelector('[value=saved]')?.remove();
    if (saved === 'direct_deposit') {
      method.add(new Option(client ? 'Use bank details already on file' : 'Direct deposit selected (preview)', 'saved'), 1);
      method.value = 'saved';
    } else if (saved) {
      method.value = saved;
    }
    syncControls();
  }

  async function store(clientId: string, level: AnswerLevel, answers: Answers, complete = false): Promise<void> {
    if (!client) {
      Object.assign(level === 1 ? preview.level_one_answers : preview.level_two_answers, answers);
      if (complete) preview[level === 1 ? 'level_one_completed_at' : 'level_two_completed_at'] = true;
      persistPreview();
      return;
    }
    const { error } = await client.rpc('save_tax_filing_answers', {
      p_client_id: clientId,
      p_level: level,
      p_answers: answers,
      p_complete: complete,
    });
    if (error) throw new Error('We couldn’t save your answers. Please try again.');
  }

  function retryFailed(): void {
    window.clearTimeout(retryTimer);
    if (!session?.loaded || busy || session.submitted) return;
    for (const level of answerLevels) {
      for (const name of session.levels[level].failed) autosave(session, level, name);
    }
  }

  function autosave(current: QuestionnaireSession, level: AnswerLevel, name: string): void {
    const state = current.levels[level];
    if (state.pending.has(name)) return;
    const write = async () => {
      let answer: boolean;
      do {
        if (session !== current) return;
        answer = state.answers[name];
        await store(current.clientId, level, { [name]: answer });
      } while (answer !== state.answers[name]);
      state.failed.delete(name);
      if (session === current && errorMessage.textContent?.startsWith('Some answers')
        && answerLevels.every(key => !current.levels[key].failed.size)) report('', forms[level]);
    };
    state.pending.set(name, write().catch(() => {
      if (session !== current) return;
      state.failed.add(name);
      if (!busy) {
        report('Some answers couldn’t be saved. We’ll retry automatically.', forms[level]);
        window.clearTimeout(retryTimer);
        retryTimer = window.setTimeout(retryFailed, 5000);
      }
    }).finally(() => state.pending.delete(name)));
  }

  async function flush(current: QuestionnaireSession, level: AnswerLevel, complete = false): Promise<void> {
    const state = current.levels[level];
    await Promise.all(state.pending.values());
    if (session !== current) throw new Error('Your session ended. Sign in to continue.');
    if (complete || state.failed.size) {
      const failed = Object.fromEntries([...state.failed].map(name => [name, state.answers[name]]));
      await store(current.clientId, level, failed, complete);
      state.failed.clear();
    }
  }

  async function saveBank(current: QuestionnaireSession, payload: Record<string, FormDataEntryValue>): Promise<void> {
    if (payload.method === 'saved') return;
    if (!client) {
      preview.bank_method = payload.method === 'later' ? 'later' : 'direct_deposit';
      setBankMethod(preview.bank_method);
      persistPreview();
      return;
    }
    const { data } = await client.auth.getSession();
    if (session !== current || data.session?.user.id !== current.clientId) throw new Error('Sign in to continue.');
    const response = await fetch('/api/tax-filing-bank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify({ ...payload, clientId: current.clientId }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result?.ok !== true) {
      const fallback = payload.method === 'later'
        ? 'We couldn’t save your choice. Select Continue to retry.'
        : 'We couldn’t save your bank details. Select Continue to retry.';
      throw new Error(result?.error || fallback);
    }
    if (session === current) setBankMethod(payload.method as BankMethod);
  }

  async function run(parent: HTMLElement, action: (current: QuestionnaireSession) => Promise<void>): Promise<void> {
    const current = session;
    if (!current?.loaded || busy) return;
    busy = true;
    report('', parent);
    syncControls();
    try {
      await action(current);
    } catch (error) {
      if (session === current) report(error instanceof Error ? error.message : 'Something went wrong. Please try again.', parent);
    } finally {
      if (session === current) {
        busy = false;
        syncControls();
        if (answerLevels.some(level => current.levels[level].failed.size)) {
          window.clearTimeout(retryTimer);
          retryTimer = window.setTimeout(retryFailed, 5000);
        }
      }
    }
  }

  function close(): void {
    session = undefined;
    busy = false;
    window.clearTimeout(retryTimer);
    page.classList.add('hidden');
    for (const form of [...Object.values(forms), bankForm, submitForm]) form.reset();
    documentList.replaceChildren();
    report('', forms[1]);
  }

  async function open(clientId: string): Promise<void> {
    close();
    const empty = (): AnswerState => ({ answers: {}, pending: new Map(), failed: new Set() });
    const current: QuestionnaireSession = {
      clientId, levels: { 1: empty(), 2: empty() }, visibleLevel: 1,
      loaded: false, submitted: false, ticketId: null,
    };
    session = current;
    retry.classList.add('hidden');
    syncControls();
    workspace.classList.add('hidden');
    page.classList.remove('hidden');
    showStage(1, false);
    window.scrollTo(0, 0);

    try {
      if (!client) Object.assign(preview, JSON.parse(sessionStorage.getItem(previewKey) || '{}'));
      const { data, error } = client ? await client.from('tax_filing_questionnaires')
        .select('level_one_answers,level_one_completed_at,level_two_answers,level_two_completed_at,bank_method,submitted_at,ticket_id')
        .eq('client_id', clientId).single() : { data: preview, error: null };
      if (session !== current) return;
      if (error) throw error;
      current.loaded = true;
      current.submitted = Boolean(data.submitted_at);
      current.ticketId = data.ticket_id;
      current.levels[1].answers = data.level_one_answers ?? {};
      current.levels[2].answers = data.level_two_answers ?? {};
      for (const level of answerLevels) {
        for (const input of forms[level].querySelectorAll<HTMLInputElement>('input')) {
          input.checked = current.levels[level].answers[input.name] === (input.value === 'yes');
        }
      }
      setBankMethod(data.bank_method);
      if (current.submitted) {
        showReceipt();
      } else {
        current.visibleLevel = !data.level_one_completed_at ? 1 : !data.level_two_completed_at ? 2 : data.bank_method ? 4 : 3;
        if (current.visibleLevel === 4) renderDocuments(current);
        showStage(current.visibleLevel, false);
        if (current.visibleLevel === 1) window.scrollTo(0, 0);
      }
    } catch {
      if (session !== current) return;
      report('We couldn’t open your questionnaire. Please try again.', forms[1]);
      retry.classList.remove('hidden');
    }
  }

  for (const level of answerLevels) {
    const form = forms[level];
    form.addEventListener('change', event => {
      const input = event.target;
      if (!session?.loaded || !(input instanceof HTMLInputElement) || !input.checked) return;
      session.levels[level].answers[input.name] = input.value === 'yes';
      updateCount(level);
      if (session.visibleLevel === 4) renderDocuments(session);
      autosave(session, level, input.name);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      void run(form, async current => {
        await flush(current, level, true);
        if (session !== current) return;
        current.visibleLevel = Math.max(current.visibleLevel, level + 1);
        showStage(current.visibleLevel, true, level + 1);
      });
    });
  }

  method.addEventListener('change', () => {
    syncControls();
    // Replacing an account on file clears it, so keep Continue for that case.
    if (method.value === 'later' && !method.querySelector('[value=saved]')) {
      bankForm.requestSubmit();
    }
  });
  bankForm.addEventListener('submit', event => {
    event.preventDefault();
    const payload = client ? Object.fromEntries(new FormData(bankForm)) : { method: method.value };
    void run(bankForm, async current => {
      await saveBank(current, payload);
      if (session !== current) return;
      current.visibleLevel = 4;
      renderDocuments(current);
      showStage(4, true);
    });
  });

  submitForm.addEventListener('submit', event => {
    event.preventDefault();
    const year = taxYear.valueAsNumber;
    void run(submitForm, async current => {
      await Promise.all(answerLevels.map(level => flush(current, level)));
      if (session !== current) return;
      if (!client) {
        preview.submitted_at = true;
        persistPreview();
        current.submitted = true;
        showReceipt();
        return;
      }
      const { data, error } = await client.rpc('submit_tax_filing_questionnaire', { p_client_id: current.clientId, p_tax_year: year });
      if (error) throw new Error('We couldn’t submit your questionnaire. Please try again.');
      if (session !== current) return;
      current.submitted = true;
      current.ticketId = data.ticket_id;
      showReceipt();
      if (data.created && data.ticket_id) void navigation.notifyTeam(data.ticket_id);
    });
  });

  leave.addEventListener('click', () => {
    if (!session?.loaded) {
      close();
      navigation.showWorkspace();
      return;
    }
    void run(stages[session.visibleLevel - 1], async current => {
      await Promise.all(answerLevels.map(level => flush(current, level)));
      if (session !== current) return;
      close();
      navigation.showWorkspace();
    });
  });

  ticketButton.addEventListener('click', () => void run(receipt, async current => {
    if (!client) {
      current.submitted = preview.submitted_at = false;
      persistPreview();
      current.visibleLevel = 4;
      renderDocuments(current);
      showStage(4, false, 1);
      return;
    }
    if (!current.ticketId) return;
    await navigation.openTicket(current.ticketId);
    close();
  }));
  retry.addEventListener('click', () => {
    if (session) void open(session.clientId);
  });
  window.addEventListener('online', retryFailed);

  return { open, close };
}
