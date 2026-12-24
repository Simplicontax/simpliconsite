import { conversation, type Area } from './conversation'
import { looksPrivate } from './privacy'
import type { LanguageModel } from './language'
import './assistant.css'

const icon = (path: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`
const sparkle = icon('M10 3c1 6 2 7 8 8-6 1-7 2-8 8-1-6-2-7-8-8 6-1 7-2 8-8ZM19 2v5m-2.5-2.5h5M19 16v5m-2.5-2.5h5')
const arrow = icon('M5 12h14m-6-6 6 6-6 6')
const external = icon('M6 18 18 6M7 6h11v11')

const suggestions = {
  site: ['How do I get started?', 'How much does filing cost?', 'What documents do I need?', 'Where can I check my refund?'],
  auth: ['How do I create an account?', 'How do I sign in?', 'How do I reset my password?'],
  workspace: ['How do I upload documents?', 'How do I reply to a ticket?', 'How do I find my files?', 'What is a W-2?'],
  filing: ['How does the organizer work?', 'Can I finish later?', 'Can I provide bank details later?', 'What documents do I need?']
}

export function mountAssistant() {
  const panel = document.createElement('dialog')
  panel.className = 'st-assistant'
  panel.setAttribute('aria-labelledby', 'st-assistant-title')
  panel.innerHTML = `
    <div class="st-head">
      <span class="st-mark">${sparkle}</span>
      <div><strong id="st-assistant-title">Ask Simplicon</strong><small>AI assistant · General guidance</small></div>
      <button type="button" aria-label="Start over" title="Start over">${icon('M4 10a8 8 0 1 1 1 7M4 4v6h6')}</button>
      <button type="button" aria-label="Close assistant" title="Close" autofocus>${icon('m6 6 12 12M18 6 6 18')}</button>
    </div>
    <div class="st-thread">
      <div class="st-intro">
        <h2>How can we help?</h2>
        <p>Ask about our services, the portal or a tax form. For personal advice, talk to one of our tax experts.</p>
        <div class="st-options"></div>
      </div>
      <div class="st-log" role="log" aria-label="Conversation" aria-live="polite"></div>
    </div>
    <div class="st-foot">
      <a href="/contact" target="_blank" rel="noopener noreferrer">Contact a tax expert ${external}</a>
      <form autocomplete="off">
        <input type="text" dir="auto" aria-label="Ask Simplicon a question" aria-describedby="st-privacy" placeholder="Ask a question…" maxlength="500" spellcheck="false" autocorrect="off">
        <button type="submit" aria-label="Send question" disabled>${icon('M12 20V4M5 11l7-7 7 7')}</button>
      </form>
      <p id="st-privacy">Leave out IDs, passwords and financial details.</p>
    </div>`
  document.body.append(panel)
  const thread = panel.querySelector<HTMLElement>('.st-thread')!
  const intro = panel.querySelector<HTMLElement>('.st-intro')!
  const options = panel.querySelector<HTMLElement>('.st-options')!
  const log = panel.querySelector<HTMLElement>('.st-log')!
  const form = panel.querySelector('form')!
  const input = form.querySelector('input')!
  const send = form.querySelector('button')!
  const [resetButton, closeButton] = panel.querySelectorAll<HTMLButtonElement>('.st-head button')
  let current: Area = 'site'
  let request: AbortController | undefined
  const resolve: LanguageModel | undefined = import.meta.env.DEV && ['localhost', '127.0.0.1'].includes(location.hostname)
    ? async input => {
      const response = await fetch('/__assistant/chat', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input), signal: request?.signal
      })
      if (!response.ok) throw Error('Local assistant unavailable')
      return response.json()
    } : undefined
  let respond = conversation(current, resolve)

  function reset() {
    request?.abort()
    request = undefined
    respond = conversation(current, resolve)
    input.readOnly = false
    input.value = ''
    send.disabled = true
    log.replaceChildren()
    intro.hidden = false
    thread.scrollTop = 0
  }
  async function ask(question: string, shortcut = false) {
    if (!question || request) return
    request = new AbortController()
    const controller = request
    intro.hidden = true
    thread.querySelector('.st-choices')?.remove()
    input.value = ''
    input.readOnly = true
    send.disabled = true
    if (!looksPrivate(question)) {
      const prompt = document.createElement('div')
      prompt.className = 'st-prompt'
      prompt.dir = 'auto'
      prompt.textContent = question
      log.append(prompt)
    }
    const waiting = document.createElement('div')
    waiting.className = 'st-wait'
    waiting.setAttribute('role', 'status')
    waiting.textContent = 'Thinking…'
    log.append(waiting)
    thread.scrollTop = thread.scrollHeight
    const reply = await respond(question, shortcut)
    if (controller.signal.aborted) return
    request = undefined
    input.readOnly = false
    waiting.remove()
    const message = document.createElement('div')
    message.className = 'st-reply'
    message.dir = 'auto'
    message.textContent = reply.answer
    if (reply.link && !(reply.link[1].startsWith('/portal') && current !== 'site')) {
      const a = document.createElement('a')
      a.href = reply.link[1]
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = reply.link[0]
      a.insertAdjacentHTML('beforeend', external)
      message.append(a)
    }
    log.append(message)
    if (reply.choices.length) {
      const choices = document.createElement('div')
      choices.className = 'st-choices'
      for (const label of reply.choices) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = label
        button.onclick = () => ask(label, true)
        choices.append(button)
      }
      log.append(choices)
    }
    if (matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true })
    thread.scrollTop = thread.scrollHeight
    const overflow = thread.getBoundingClientRect().top - message.getBoundingClientRect().top
    if (overflow > 0) thread.scrollTop -= overflow + 8
  }

  function open(area: Area) {
    current = area
    reset()
    options.replaceChildren(...suggestions[area].map(question => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = question
      button.insertAdjacentHTML('beforeend', arrow)
      button.onclick = () => ask(question, true)
      return button
    }))
    panel.showModal()
    if (matchMedia('(pointer: fine)').matches) input.focus()
  }

  input.oninput = () => { send.disabled = !input.value.trim() }
  form.onsubmit = event => {
    event.preventDefault()
    ask(input.value.trim())
  }
  closeButton.onclick = () => panel.close()
  resetButton.onclick = reset
  panel.onclose = reset
  panel.onclick = event => {
    if (event.target !== panel) return
    const r = panel.getBoundingClientRect()
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) panel.close()
  }
  window.addEventListener('pagehide', () => { panel.close(); reset() })

  function launcher(area: Area) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'st-launch st-' + area
    button.setAttribute('aria-label', 'Ask Simplicon')
    button.setAttribute('aria-haspopup', 'dialog')
    button.title = 'Ask Simplicon'
    button.innerHTML = sparkle + '<span>Ask Simplicon</span>'
    button.onclick = () => open(area)
    return button
  }

  document.querySelector('.floating-contact-rail')?.append(launcher('site'))
  document.querySelector('#portalApp .topbar-actions')?.prepend(launcher('workspace'))
  document.querySelector('#callWorkspace .call-tools')?.append(launcher('filing'))
  document.querySelector('#closeOrganizer')?.before(launcher('filing'))
  document.querySelector('#leaveFilingQuestionnaire')?.before(launcher('filing'))
  const auth = document.querySelector('#authShell')
  if (auth) {
    auth.append(launcher('auth'))
    new MutationObserver(() => panel.close()).observe(auth, { attributes: true, attributeFilter: ['class'] })
  }
}
