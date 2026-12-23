import '../hero.css';

const hero = document.querySelector<HTMLElement>('.home-hero')!;
const steps = hero.querySelectorAll<HTMLElement>('.dashboard-steps article');
const bar = hero.querySelector<HTMLElement>('.progress-bar i')!;
const caption = hero.querySelector<HTMLElement>('.dashboard-progress strong')!;
const badge = hero.querySelector<HTMLElement>('.filing-card')!;
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const stages = [
  ['Receiving documents', 'Secure upload', 'Organizer and tax forms', 26],
  ['Review in progress', 'Specialist review', 'Checking your documents', 62],
  ['Ready to approve', 'Return ready', 'Review your final return', 88],
  ['Filing complete', 'Return filed', 'Copy stored securely', 100],
] as const;
let stage = 0;
let visible = true;
let timer = 0;
let scrollFrame = 0;

function updateDepth() {
  if (scrollFrame || !visible || motion.matches) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    const bounds = hero.getBoundingClientRect();
    const offset = Math.min(1, Math.max(0, -bounds.top / bounds.height));
    hero.style.setProperty('--orbit-scroll', offset * 125 + 'px');
    hero.style.setProperty('--flow-scroll', offset * 62 + 'px');
    hero.style.setProperty('--paper-scroll', offset * 24 + 'px');
    hero.style.setProperty('--workspace-scale', String(1 + offset * .035));
  });
}
window.addEventListener('scroll', updateDepth, { passive: true });
window.addEventListener('resize', updateDepth);

function renderStage() {
  const [label, title, detail, progress] = stages[stage];
  hero.dataset.stage = String(stage);
  caption.textContent = label;
  bar.style.width = progress + '%';
  badge.querySelector('strong')!.textContent = title;
  badge.querySelector('small')!.textContent = detail;
  badge.querySelector('span')!.textContent = ['↑', '•••', '✓', '✓'][stage];
  steps.forEach((step, index) => {
    const complete = index < stage;
    step.classList.toggle('complete', complete);
    step.classList.toggle('active', index === stage);
    step.querySelector('span')!.textContent = complete ? '✓' : String(index + 1);
    step.querySelector('small')!.textContent = complete
      ? ['Received securely', 'Review complete', 'Return filed'][index]
      : index === stage ? detail : 'Up next';
  });
  steps[0].querySelector('strong')!.textContent = stage ? 'Organizer received' : 'Upload organizer';
}

function syncPlayback() {
  clearInterval(timer);
  const playing = visible && !document.hidden && !motion.matches;
  hero.classList.toggle('hero-paused', !playing);
  if (playing) updateDepth();
  if (motion.matches) stage = 1;
  renderStage();
  if (playing && stage !== 0) timer = window.setTimeout(nextStage, 3400);
}

function nextStage() {
  stage = (stage + 1) % stages.length;
  syncPlayback();
}

// Offscreen and reduced-motion playback remain automatic.
hero.querySelector<HTMLElement>('.tax-sheet:last-child')!.addEventListener('animationend', event => {
  if (event.animationName === 'sheet-file' && stage === 0) nextStage();
});

motion.addEventListener('change', syncPlayback);
document.addEventListener('visibilitychange', syncPlayback);
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  syncPlayback();
}).observe(hero);
syncPlayback();
