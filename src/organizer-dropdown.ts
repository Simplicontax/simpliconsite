export function wireOrganizerDropdown(select: HTMLSelectElement, reportError: (message: string) => void): () => void {
  const field = select.parentElement!;
  const label = select.labels![0];
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = `${select.id}Trigger`;
  trigger.className = 'organizer-dropdown-trigger';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-required', 'true');
  label.id = `${select.id}Label`;
  label.htmlFor = trigger.id;
  trigger.setAttribute('aria-labelledby', label.id);

  const list = document.createElement('div');
  list.id = `${select.id}List`;
  list.className = 'organizer-dropdown-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-labelledby', label.id);
  trigger.setAttribute('aria-controls', list.id);
  const supportsPopover = typeof list.showPopover === 'function';
  if (supportsPopover) list.popover = 'manual';

  const groups = new Map<HTMLOptGroupElement, HTMLElement>();
  const choices = [...select.options].filter(option => option.value).map((option, index) => {
    const parent = option.parentElement;
    if (parent instanceof HTMLOptGroupElement && !groups.has(parent)) {
      const group = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'organizer-dropdown-group';
      heading.textContent = parent.label;
      heading.setAttribute('aria-hidden', 'true');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', parent.label);
      group.append(heading);
      list.append(group);
      groups.set(parent, group);
    }
    const row = document.createElement('div');
    row.id = `${list.id}-${index}`;
    row.setAttribute('role', 'option');
    row.textContent = option.label;
    (parent instanceof HTMLOptGroupElement ? groups.get(parent)! : list).append(row);
    row.addEventListener('click', () => choose(index));
    return { option, row };
  });

  let active = 0;
  let search = '';
  let lastKeyAt = 0;

  function positionMenu(): void {
    if (!supportsPopover || list.hidden) return;
    const anchor = trigger.getBoundingClientRect();
    const viewportTop = window.visualViewport?.offsetTop ?? 0;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const gap = 4;
    const above = anchor.top - viewportTop - gap;
    const below = viewportTop + viewportHeight - anchor.bottom - gap;
    list.style.width = `${anchor.width}px`;
    list.style.maxHeight = '';
    const openAbove = below < list.offsetHeight && above > below;
    list.style.maxHeight = `min(10.5rem, 40dvh, ${Math.max(0, openAbove ? above : below)}px)`;
    list.style.left = `${anchor.left}px`;
    list.style.top = `${openAbove ? anchor.top - gap - list.offsetHeight : anchor.bottom + gap}px`;
  }

  function closeMenu(): void {
    if (supportsPopover && list.matches(':popover-open')) list.hidePopover();
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    search = '';
  }

  function syncSelection(): void {
    trigger.textContent = select.selectedOptions[0]?.label ?? '';
    for (const { option, row } of choices) row.setAttribute('aria-selected', String(option.selected));
    if (trigger.hasAttribute('aria-invalid')) {
      trigger.removeAttribute('aria-invalid');
      reportError('');
    }
  }

  function highlight(index: number): void {
    choices[active].row.classList.remove('active');
    active = Math.max(0, Math.min(index, choices.length - 1));
    const row = choices[active].row;
    row.classList.add('active');
    trigger.setAttribute('aria-activedescendant', row.id);
    const bounds = list.getBoundingClientRect();
    const option = row.getBoundingClientRect();
    if (option.top < bounds.top) list.scrollTop += option.top - bounds.top - list.clientTop;
    else if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom + list.clientTop;
  }

  function openMenu(): void {
    list.hidden = false;
    if (supportsPopover) list.showPopover();
    positionMenu();
    trigger.setAttribute('aria-expanded', 'true');
    highlight(choices.findIndex(({ option }) => option.selected));
  }

  function choose(index: number): void {
    select.value = choices[index].option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    closeMenu();
    trigger.focus({ preventScroll: true });
  }

  select.hidden = true;
  field.append(trigger, list);
  closeMenu();
  syncSelection();

  select.addEventListener('change', syncSelection);
  select.addEventListener('invalid', (event) => {
    event.preventDefault();
    trigger.setAttribute('aria-invalid', 'true');
    reportError(select.options[0].label + '.');
    trigger.focus();
  });
  trigger.addEventListener('click', () => {
    if (!list.hidden) {
      closeMenu();
      return;
    }
    trigger.focus({ preventScroll: true });
    openMenu();
  });
  trigger.addEventListener('blur', closeMenu);
  list.addEventListener('mousedown', (event) => event.preventDefault());
  const dialog = field.closest('dialog')!;
  dialog.addEventListener('pointerdown', (event) => {
    if (!field.contains(event.target as Node)) closeMenu();
  });
  dialog.addEventListener('scroll', positionMenu);
  window.addEventListener('resize', positionMenu);
  window.visualViewport?.addEventListener('resize', positionMenu);
  window.visualViewport?.addEventListener('scroll', positionMenu);

  trigger.addEventListener('keydown', (event) => {
    const { key } = event;
    if (key === 'Escape' && !list.hidden) {
      event.preventDefault();
      closeMenu();
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (list.hidden) openMenu();
      else choose(active);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
      event.preventDefault();
      const wasClosed = list.hidden;
      if (wasClosed) openMenu();
      if (key === 'Home') highlight(0);
      else if (key === 'End') highlight(choices.length - 1);
      else if (!wasClosed) highlight(active + (key === 'ArrowDown' ? 1 : -1));
    } else if (key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (list.hidden) openMenu();
      const now = Date.now();
      search = (now - lastKeyAt < 650 ? search : '') + key.toLowerCase();
      lastKeyAt = now;
      const match = choices.findIndex(({ option }) => option.label.toLowerCase().startsWith(search));
      if (match >= 0) highlight(match);
    }
  });

  return () => {
    closeMenu();
    syncSelection();
  };
}
