export function mountServices(nav: HTMLElement, toggle: HTMLElement) {
  const link = nav.querySelector<HTMLAnchorElement>('a[href="/services"]');
  if (!link) return;
  const wrapper = document.createElement('div');
  wrapper.className = 'service-picker';
  wrapper.innerHTML = `
    <button type="button" class="service-trigger" aria-expanded="false" aria-controls="servicePanel">Services</button>
    <div id="servicePanel" hidden>
      <div class="service-columns">
        <div>
          <h3><svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 7 0 0 1 16 0v2"/></svg>Individuals & families</h3>
          <a href="/services#individual">Individual tax filing<small>Wages, investments and rental income</small></a>
          <a href="/services#itin">ITIN applications<small>New numbers and renewals</small></a>
          <a href="/services#amended">Amended returns<small>Corrections to past filings</small></a>
        </div>
        <div>
          <h3><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20"/></svg>International filing</h3>
          <a href="/us-tax-filing">United States<small>Federal, state and local returns</small></a>
          <a href="/india-tax-filing">India<small>Income tax returns and NRI filing</small></a>
          <a href="/services#cross-border">Cross-border tax<small>Foreign assets, income and treaties</small></a>
        </div>
        <div>
          <h3><svg viewBox="0 0 24 24"><rect x="2" y="7" width="20" height="14" rx="3"/><path d="M8 7V4h8v3M2 12q10 5 20 0M12 13v3"/></svg>Business & advisory</h3>
          <a href="/services#business">Business tax filing<small>Contractors, partnerships and companies</small></a>
          <a href="/services#planning">Tax planning<small>Estimates and year-round guidance</small></a>
          <a href="/services#notices">Notices & representation<small>Deadlines, responses and reviews</small></a>
        </div>
      </div>
      <div class="service-actions"><a href="/services">View all services →</a><a href="/contact">Ask a tax specialist →</a></div>
    </div>`;
  const trigger = wrapper.querySelector('button')!;
  const panel = wrapper.querySelector<HTMLElement>('#servicePanel')!;
  trigger.classList.toggle('active', link.classList.contains('active'));
  link.replaceWith(wrapper);
  const desktop = matchMedia('(min-width: 961px)');
  let timer = 0;
  let preview = false;
  function show(open: boolean, hover = false) {
    clearTimeout(timer);
    preview = hover;
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
  }
  trigger.onclick = () => show(panel.hidden || preview);
  wrapper.onpointerenter = event => {
    clearTimeout(timer);
    if (desktop.matches && event.pointerType === 'mouse' && panel.hidden) show(true, true);
  };
  wrapper.onpointerleave = () => {
    if (desktop.matches && !panel.contains(document.activeElement))
      timer = window.setTimeout(() => show(false), 220);
  };
  wrapper.addEventListener('focusout', event => {
    if (!wrapper.contains(event.relatedTarget as Node)) show(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      show(false);
      trigger.focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!wrapper.contains(event.target as Node)) show(false);
  });
  panel.onclick = event => {
    if ((event.target as Element).closest('a')) show(false);
  };
  toggle.addEventListener('click', () => show(false));
  desktop.addEventListener('change', () => show(false));
}

