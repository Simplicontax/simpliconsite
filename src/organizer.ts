import { wireOrganizerDropdown } from './organizer-dropdown';

const commonCodes: Record<string, string> = {
  '1': 'United States, Canada and NANP',
  '44': 'United Kingdom',
  '61': 'Australia',
  '65': 'Singapore',
  '91': 'India',
  '971': 'United Arab Emirates',
};

const callingCodes = (
  '1 7 20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 ' +
  '60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98 211 212 213 216 218 220 221 222 223 ' +
  '224 225 226 227 228 229 230 231 232 233 234 235 236 237 238 239 240 241 242 243 244 245 ' +
  '246 247 248 249 250 251 252 253 254 255 256 257 258 260 261 262 263 264 265 266 267 268 ' +
  '269 290 291 297 298 299 350 351 352 353 354 355 356 357 358 359 370 371 372 373 374 375 ' +
  '376 377 378 380 381 382 383 385 386 387 389 420 421 423 500 501 502 503 504 505 506 507 ' +
  '508 509 590 591 592 593 594 595 596 597 598 599 670 672 673 674 675 676 677 678 679 680 ' +
  '681 682 683 685 686 687 688 689 690 691 692 850 852 853 855 856 880 886 960 961 962 963 ' +
  '964 965 966 967 968 970 971 972 973 974 975 976 977 992 993 994 995 996 998'
).split(' ');

export function wireOrganizer(onSubmitted: (email: string) => void): void {
  const dialog = document.querySelector<HTMLDialogElement>('#organizerDialog')!;
  const form = document.querySelector<HTMLFormElement>('#organizerForm')!;
  const screens = [...form.querySelectorAll<HTMLFieldSetElement>('.organizer-screen')];
  const heading = document.querySelector<HTMLElement>('#organizerHeading')!;
  const progress = document.querySelector<HTMLElement>('#organizerProgress')!;
  const bar = document.querySelector<HTMLElement>('#organizerProgressBar')!;
  const status = document.querySelector<HTMLElement>('#organizerStatus')!;
  const back = document.querySelector<HTMLButtonElement>('#organizerBack')!;
  const close = document.querySelector<HTMLButtonElement>('#closeOrganizer')!;
  const proceed = document.querySelector<HTMLButtonElement>('#organizerProceed')!;
  const countryCode = form.querySelector<HTMLSelectElement>('[name="countryCode"]')!;
  const filingAddress = form.querySelector<HTMLTextAreaElement>('[name="filingAddress"]')!;
  const mailingAddress = form.querySelector<HTMLTextAreaElement>('[name="mailingAddress"]')!;
  const sameAddress = form.querySelector<HTMLInputElement>('[name="sameAddress"]')!;
  const otherFields = [...form.querySelectorAll<HTMLInputElement>('[data-organizer-other]')].map(input => {
    const select = form.elements.namedItem(input.dataset.organizerOther!) as HTMLSelectElement;
    return { input, select };
  });
  const resetDropdowns = otherFields.map(({ select }) => wireOrganizerDropdown(select, message => {
    status.textContent = message;
  }));
  form.querySelector<HTMLInputElement>('[name="dateOfBirth"]')!.max = new Date().toISOString().slice(0, 10);
  for (const code of callingCodes) {
    const label = commonCodes[code] ? `+${code} ${commonCodes[code]}` : `+${code}`;
    countryCode.add(new Option(label, `+${code}`));
  }

  let step = 0;
  let submitting = false;
  let submission: { email: string; id: string } | undefined;

  function syncOtherFields(): void {
    for (const { input, select } of otherFields) {
      const showOther = select.value === 'other';
      input.disabled = !showOther;
      input.closest('label')!.classList.toggle('hidden', !showOther);
    }
  }

  function renderScreen(): void {
    for (const [index, screen] of screens.entries()) {
      screen.disabled = index !== step;
      screen.classList.toggle('hidden', index !== step);
    }
    heading.textContent = screens[step].dataset.heading!;
    progress.textContent = `Screen ${step + 1} of ${screens.length}`;
    bar.style.width = `${(step + 1) / screens.length * 100}%`;
    back.disabled = step === 0;
    proceed.textContent = step === screens.length - 1 ? 'Proceed' : 'Continue';
    status.textContent = '';
    if (dialog.open) heading.focus();
  }

  function syncMailingAddress(): void {
    mailingAddress.readOnly = sameAddress.checked;
    if (sameAddress.checked) mailingAddress.value = filingAddress.value;
  }

  document.querySelector('#openOrganizer')!.addEventListener('click', () => {
    renderScreen();
    dialog.showModal();
    heading.focus();
  });
  function closeOrganizer(): void {
    dialog.close();
    form.reset();
    resetDropdowns.forEach(reset => reset());
    syncOtherFields();
    syncMailingAddress();
    step = 0;
    submission = undefined;
  }
  close.addEventListener('click', closeOrganizer);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!submitting) closeOrganizer();
  });
  back.addEventListener('click', () => {
    step -= 1;
    renderScreen();
  });
  sameAddress.addEventListener('change', syncMailingAddress);
  filingAddress.addEventListener('input', syncMailingAddress);
  for (const { select } of otherFields) select.addEventListener('change', syncOtherFields);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    for (const field of screens[step].querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=checkbox]),textarea')) {
      field.value = field.value.trim();
    }
    if (!form.reportValidity()) return;
    if (step < screens.length - 1) {
      step += 1;
      renderScreen();
      return;
    }

    const fields = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[name]:not([name=sameAddress])');
    const answers = Object.fromEntries([...fields].map(field => [field.name, field.value]));
    for (const { input, select } of otherFields) {
      if (select.value === 'other') answers[select.name] = input.value.trim();
    }
    if (answers.phone.replace(/\D/g, '').length < 4 || (answers.countryCode + answers.phone).replace(/\D/g, '').length > 15) {
      status.textContent = 'Enter a valid contact number for the selected country code.';
      return;
    }
    const email = answers.email.toLowerCase();
    if (submission?.email !== email) submission = { email, id: crypto.randomUUID() };
    submitting = true;
    proceed.disabled = back.disabled = close.disabled = true;
    screens[step].disabled = true;
    status.textContent = 'Submitting your Tax Organizer…';
    let submitted = false;
    try {
      const response = await fetch('/api/tax-organizer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...answers, submissionId: submission.id }),
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true) {
        status.textContent = result.error || 'We could not submit your organizer. Please try again.';
        return;
      }
      submitted = true;
    } catch {
      status.textContent = 'We could not submit your organizer. Please try again.';
    } finally {
      submitting = false;
      screens[step].disabled = false;
      proceed.disabled = back.disabled = close.disabled = false;
    }
    if (submitted) {
      closeOrganizer();
      onSubmitted(answers.email);
    }
  });
}
