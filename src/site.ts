import { mountFloatingContact } from './floating-contact';
import { mountAssistant } from './assistant';
import { mountServices } from './services-menu';

const header = document.getElementById('siteHeader');
const toggle = document.getElementById('menuToggle');
const nav = document.getElementById('siteNav');
if (nav && toggle) mountServices(nav, toggle);

toggle?.addEventListener('click', () => {
  const open = nav?.classList.toggle('open') ?? false;
  toggle.classList.toggle('active', open);
  toggle.setAttribute('aria-expanded', String(open));
});

nav?.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
  nav.classList.remove('open');
  toggle?.classList.remove('active');
  toggle?.setAttribute('aria-expanded', 'false');
}));

window.addEventListener('scroll', () => header?.classList.toggle('scrolled', window.scrollY > 18), { passive: true });

const revealObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry) => {
    if (entry.isIntersecting) {
      entry.target.classList.add('revealed');
      revealObserver.unobserve(entry.target);
    }
  });
}, { threshold: 0.12 });

document.querySelectorAll<HTMLElement>('.modern-service, .country-cards article, .process-grid article, .reveal').forEach((element, index) => {
  if (element.classList.contains('reveal')) element.style.transitionDelay = `${Math.min(index % 4, 3) * 70}ms`;
  revealObserver.observe(element);
});

const jurisdictionShowcase = document.querySelector<HTMLElement>('[data-jurisdiction-showcase]');
if (jurisdictionShowcase) {
  const rows = Array.from(jurisdictionShowcase.querySelectorAll<HTMLButtonElement>('[data-jurisdiction-index]'));
  const highlight = jurisdictionShowcase.querySelector<HTMLElement>('.jurisdiction-highlight');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let activeIndex = 0;
  let visible = false;
  let interacting = false;
  let rotationTimer: number | undefined;

  const positionHighlight = (): void => {
    const row = rows[activeIndex];
    if (!row || !highlight) return;
    jurisdictionShowcase.style.setProperty('--highlight-y', String(row.offsetTop) + 'px');
    jurisdictionShowcase.style.setProperty('--highlight-height', String(row.offsetHeight) + 'px');
  };

  const setActiveJurisdiction = (index: number): void => {
    if (!rows.length) return;
    activeIndex = (index + rows.length) % rows.length;
    jurisdictionShowcase.dataset.active = String(activeIndex);
    rows.forEach((row, rowIndex) => {
      const active = rowIndex === activeIndex;
      row.classList.toggle('active', active);
      row.setAttribute('aria-pressed', String(active));
    });
    window.requestAnimationFrame(positionHighlight);
  };

  const stopRotation = (): void => {
    if (rotationTimer !== undefined) window.clearInterval(rotationTimer);
    rotationTimer = undefined;
  };

  const startRotation = (): void => {
    stopRotation();
    if (reduceMotion || !visible || interacting || rows.length < 2) return;
    rotationTimer = window.setInterval(() => setActiveJurisdiction(activeIndex + 1), 3200);
  };

  rows.forEach((row, index) => {
    row.addEventListener('pointerenter', () => setActiveJurisdiction(index));
    row.addEventListener('focus', () => setActiveJurisdiction(index));
    row.addEventListener('click', () => setActiveJurisdiction(index));
  });

  jurisdictionShowcase.addEventListener('pointerenter', () => { interacting = true; stopRotation(); });
  jurisdictionShowcase.addEventListener('pointerleave', () => { interacting = false; startRotation(); });
  jurisdictionShowcase.addEventListener('focusin', () => { interacting = true; stopRotation(); });
  jurisdictionShowcase.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && jurisdictionShowcase.contains(event.relatedTarget)) return;
    interacting = false;
    startRotation();
  });

  const showcaseObserver = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) startRotation(); else stopRotation();
  }, { threshold: 0.35 });
  showcaseObserver.observe(jurisdictionShowcase);
  new ResizeObserver(positionHighlight).observe(jurisdictionShowcase);
  setActiveJurisdiction(0);
}
const priceButtons = document.querySelectorAll<HTMLButtonElement>('[data-price-filter]');
const priceGroups = document.querySelectorAll<HTMLElement>('[data-price-group]');
priceButtons.forEach((button) => button.addEventListener('click', () => {
  const filter = button.dataset.priceFilter;
  priceButtons.forEach((item) => item.classList.toggle('active', item === button));
  priceGroups.forEach((group) => group.classList.toggle('active', group.dataset.priceGroup === filter));
}));

const resourceButtons = document.querySelectorAll<HTMLButtonElement>('[data-resource-filter]');
const resourceCards = document.querySelectorAll<HTMLElement>('[data-resource-category]');
const resourceSearch = document.getElementById('resourceSearch') as HTMLInputElement | null;
const resourceEmpty = document.getElementById('resourceEmpty');
let resourceFilter = 'all';

function filterResources(): void {
  const query = resourceSearch?.value.trim().toLowerCase() ?? '';
  let visible = 0;
  resourceCards.forEach((card) => {
    const categoryMatch = resourceFilter === 'all' || card.dataset.resourceCategory === resourceFilter;
    const queryMatch = !query || (card.textContent ?? '').toLowerCase().includes(query);
    const show = categoryMatch && queryMatch;
    card.classList.toggle('filtered-out', !show);
    if (show) visible += 1;
  });
  resourceEmpty?.classList.toggle('hidden', visible > 0);
}

resourceButtons.forEach((button) => button.addEventListener('click', () => {
  resourceFilter = button.dataset.resourceFilter ?? 'all';
  resourceButtons.forEach((item) => item.classList.toggle('active', item === button));
  filterResources();
}));
resourceSearch?.addEventListener('input', filterResources);

const contactForm = document.getElementById('contactForm') as HTMLFormElement | null;
const callbackRequested = location.hash === '#callback' || location.hash === '#discount-call';
const discountRequested = location.hash === '#discount' || location.hash === '#discount-call';
if (contactForm && (callbackRequested || discountRequested)) {
  const message = contactForm.querySelector<HTMLTextAreaElement>('#message');
  const phone = contactForm.querySelector<HTMLInputElement>('#phone');
  if (message && !message.value) {
    const discountQuestion = 'Could you check whether a discount is available for my tax filing and confirm the final fee?';
    message.value = discountRequested
      ? (callbackRequested ? 'Please call me about the filing fee. ' : '') + discountQuestion
      : 'Please call me about my tax return.';
  }
  if (phone && callbackRequested) phone.required = true;
  if (contactForm.dataset.demo) {
    const button = contactForm.querySelector<HTMLButtonElement>('[type="submit"]');
    if (button) button.textContent = 'Preview enquiry';
  }
  contactForm.scrollIntoView({ block: 'center' });
}
const formSuccess = document.getElementById('formSuccess');
const formError = document.getElementById('formError');
contactForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!contactForm.reportValidity()) return;
  if (import.meta.env.DEV && contactForm.dataset.demo) {
    contactForm.style.display = 'none';
    if (formSuccess) formSuccess.style.display = 'block';
    return;
  }

  const submitButton = contactForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  const originalButtonContent = submitButton?.innerHTML ?? '';
  formError?.classList.remove('show');
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.innerHTML = '<i class="form-spinner" aria-hidden="true"></i> Sending…';
  }

  try {
    const payload = Object.fromEntries(new FormData(contactForm).entries());
    const response = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
    if (!response.ok || !result.ok) throw new Error(result.error || 'We could not send your enquiry.');

    contactForm.style.display = 'none';
    if (formSuccess) formSuccess.style.display = 'block';
  } catch (error) {
    if (formError) {
      formError.textContent = error instanceof Error ? error.message : 'We could not send your enquiry. Please email info@simplicontax.com.';
      formError.classList.add('show');
    }
  } finally {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.innerHTML = originalButtonContent;
    }
  }
});

document.getElementById('sendAnother')?.addEventListener('click', () => {
  contactForm?.reset();
  formError?.classList.remove('show');
  if (contactForm) contactForm.style.display = 'grid';
  if (formSuccess) formSuccess.style.display = 'none';
});

mountFloatingContact();
mountAssistant();

// Fade individual groups within long sections as they cross either viewport edge.
const fadeTargets = document.querySelectorAll<HTMLElement>([
  'main > section:not(.tax-section,.trust-strip,.home-hero,.services-section) > .container',
  '.tax-intro', '.tax-form > div', '.tax-breakdown', '.services-section .section-heading',
  '.services-grid-modern > article', '.hero-copy', '.hero-visual', '.review-viewport'
].join(','));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let queued = false;
function scheduleFade() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const top = header?.getBoundingClientRect().bottom ?? 0;
    const band = Math.min(190, (innerHeight - top) * .27);
    const values = Array.from(fadeTargets, el => {
      const rect = el.getBoundingClientRect();
      const visible = Math.min(rect.bottom - top, innerHeight - rect.top);
      return reduced.matches || scrollY < 3 ? 1 : .12 + .88 * Math.min(1, Math.max(0, visible / band));
    });
    fadeTargets.forEach((el,i) => el.style.setProperty('--scroll-opacity', values[i].toFixed(3)));
  });
}
window.addEventListener('scroll', scheduleFade, { passive: true });
window.addEventListener('resize', scheduleFade);
reduced.addEventListener('change', scheduleFade);
new ResizeObserver(scheduleFade).observe(document.body);
scheduleFade();

// Keep pointer coordinates relative to stationary containers, even as their layers tilt.
const pointerMotion = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
document.querySelectorAll<HTMLElement>('.home-hero, .site-header .site-logo').forEach(surface => {
  const logo = surface.classList.contains('site-logo');
  let frame = 0;
  const reset = () => {
    cancelAnimationFrame(frame);
    surface.style.removeProperty('--tilt');
    surface.style.removeProperty('--lift');
    surface.style.removeProperty('--light-x');
    surface.style.removeProperty('--light-y');
    surface.style.removeProperty('--orbit-x');
    surface.style.removeProperty('--orbit-y');
  };
  surface.addEventListener('pointermove', event => {
    if (!pointerMotion.matches || event.pointerType === 'touch') return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const box = surface.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width;
      const y = (event.clientY - box.top) / box.height;
      if (!logo) {
        surface.style.setProperty('--orbit-x', (x - .5) * 100 + 'px');
        surface.style.setProperty('--orbit-y', (y - .5) * 76 + 'px');
      }
      surface.style.setProperty('--tilt', (x - .5) * (logo ? 10 : 13) + 'deg');
      surface.style.setProperty('--lift', (.5 - y) * (logo ? 8 : 9) + 'deg');
      surface.style.setProperty('--light-x', x * 100 + '%');
      surface.style.setProperty('--light-y', y * 100 + '%');
    });
  });
  surface.addEventListener('pointerleave', reset);
  surface.addEventListener('pointercancel', reset);
  pointerMotion.addEventListener('change', reset);
});
