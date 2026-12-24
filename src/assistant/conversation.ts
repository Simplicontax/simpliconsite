import { answer, topics, type Reply } from './answer.ts'

import { usesFirmVoice, validDialogue, type Exchange, type Interpretation, type LanguageModel } from './language.ts'

export type Area = 'site' | 'auth' | 'workspace' | 'filing'
export type Turn = Reply & { choices: string[] }

const choices = {
  start: 'Start filing', newClient: 'I’m new', existing: 'I have an account',
  callback: 'Request a call', discount: 'Ask about discounts', resume: 'Finish later', organizer: 'Show the steps',
  documents: 'What do I need?', pricing: 'Check fees', duration: 'How long does it take?',
  login: 'Sign in', password: 'Sign-in help', upload: 'Upload files', tickets: 'Find my ticket',
  contact: 'Talk to someone', bank: 'Skip bank details', missing: 'I’m missing a form',
  next: 'What happens next?', refund: 'Track a refund', services: 'Explore services',
  usa: 'United States', india: 'India', other: 'Another country', stuck: 'I’m stuck'
}
type Choice = keyof typeof choices
const menu: Choice[] = ['start', 'documents', 'contact']
const suggestions: Record<string, Choice[]> = {
  hello: menu, unknown: menu, services: ['start', 'pricing', 'contact'],
  pricing: ['discount', 'start', 'callback'], included: ['pricing', 'start'],
  resume: ['existing', 'callback'], login: ['password', 'next'], password: ['contact'],
  organizer: ['resume', 'bank', 'documents'], bank: ['documents', 'next'],
  documents: ['missing', 'upload'], indiaDocuments: ['missing', 'upload'],
  upload: ['tickets', 'missing'], tickets: ['upload', 'contact'],
  refund: ['tickets', 'contact'], expert: ['callback', 'tickets'],
  w2: ['missing', 'upload'], '1099': ['missing', 'upload'], broker: ['missing', 'upload'],
  contact: ['callback', 'tickets'], missing: ['tickets', 'callback'],
  stuck: ['password', 'upload', 'callback'], other: ['services', 'contact'],
  duration: ['resume', 'callback'], callback: ['start'], thanks: [], private: []
}

const clarify: Reply = { id: 'unknown', answer: 'I’m not sure what you mean yet. What would you like to do?' }
const referral = { id: 'expert', answer: 'Our tax specialists can review your situation privately. You can request a call or send a message in your ticket’s Activity tab.', link: ['Contact us', '/contact'] }
const countryPattern = /\b(united states|u\.?s\.?a?|india|indian|canada|uk|united kingdom)\b/i

// Only keep the fields needed to interpret the next turn, never a transcript.
export function conversation(area: Area, model?: LanguageModel) {
  const history: Exchange[] = []
  let year = ''
  let country = ''
  let previous = ''
  let registered = area === 'workspace'
  let filing = area === 'filing'
  let pending: 'account' | 'call' | 'discountCall' | 'country' | undefined
  let step = 0

  return async function respond(text: string, shortcut = false): Promise<Turn> {
    const q = text.trim().normalize('NFKC').toLowerCase().replace(/’/g, "'").replace(/[.!?]+$/, '')
    const basic = answer(q)
    const reply = (item: Reply, options = suggestions[item.id] ?? ['start', 'contact']): Turn =>
      ({ ...item, choices: options.map(key => choices[key]) })
    if (basic.id === 'private') return reply(basic)

    const yes = /^(?:yes|yep|yeah|y|ok(?:ay)?|sure|please|i do|i have|absolutely|go ahead)(?:,? (?:please|i do|i have))?$/.test(q)
    const no = /^(?:no|n|nope|not yet|i don'?t|i have not|i haven'?t)(?:,? (?:thanks|thank you|i don'?t))?$/.test(q)
    const price = /^(?:how much|how much is it|how much for that|what about cost|and the price)$/.test(q)
    const discountFollowup = pending === 'discountCall' &&
      (price || /^(?:how much off|how much can (?:you offer|i save)|what percentage|am i eligible|do i qualify|on (?:the )?filing (?:price|fee)|for students|for me|can you apply it|can i get it)$/.test(q))
    if (basic.id === 'expert' && !discountFollowup && !(price && (filing || previous === 'services'))) {
      previous = 'expert'
      pending = undefined
      return reply(referral)
    }
    const newYear = q.match(/\b20\d{2}\b/g)?.pop()
    if (newYear) year = newYear
    const place = q.replace(/\b(?:call|email|contact|tell|help) us\b/g, '').match(countryPattern)?.[1]
    if (place) country = /^ind/.test(place) ? 'India' : /^c/.test(place) ? 'Canada' :
      /^(uk|united kingdom)$/.test(place) ? 'UK' : 'US'

    const goal = [year, country, 'return'].filter(Boolean).join(' ')
    const selected = Object.entries(choices).find(([, label]) => label.toLowerCase() === q)?.[0]
    const account = /\b(?:already (?:have|registered|signed up|a client)|existing (?:client|customer|user)|i have an account|returning client|signed in already|i('m| am) registered)\b/.test(q)
    const first = /\b(?:new (?:client|customer|user)|i(?:'m| am) new|first time|no account|(?:do not|don'?t) have an account|not registered)\b/.test(q)
    if (account || first) registered = account
    const continuation = /\b(?:what(?:'s| is)? next|then what|what happens (?:after|next)|after that|what now|what do i do next|i did that|next step)\b|^(?:done|and next|next)$/.test(q)
    const filingRequest = /\b(?:file|filing|return|start|begin)\b/.test(q) &&
      (Boolean(newYear) || /\b(?:need|have|want|like|ready|trying|looking|plan|wish|time) to (?:file|start|begin)\b/.test(q))
    if (filingRequest) filing = true

    function intent(): string {
      if (selected && !(place && (pending === 'country' || previous === 'documents' || previous === 'indiaDocuments'))) return selected
      if (yes || no) {
        if (pending === 'account') return yes ? 'existing' : 'newClient'
        if (pending === 'discountCall') return yes ? 'callback' : 'writtenDiscount'
        if (pending === 'call') return yes ? 'callback' : 'continue'
        if (pending === 'country') return 'country'
        return no ? 'decline' : 'clarify'
      }
      if (pending === 'discountCall' && /\b(?:email|message|no call|don'?t call|do not call)\b/.test(q)) return 'writtenDiscount'
      if (/\b(?:call me|call back|callback|phone call|request a call|talk on the phone|get a call|speak on the phone)\b/.test(q)) return 'callback'
      if (basic.id === 'discount' || discountFollowup) return 'discount'
      if (basic.id === 'shortTime') return 'shortTime'
      if (/\b(?:need|want|like|talk to|speak (?:to|with)|connect me (?:with|to)) (?:a )?(?:human|person|real person|someone|somebody|agent)\b|can (?:someone|somebody) help/.test(q)) return 'contact'
      if (/\b(?:how (?:long|quick|fast|much time)|time (?:frame|needed|taken)|turnaround|how soon|takes? how long|when .*wraps? up)\b/.test(q) && !/refund/.test(q)) return 'duration'
      if (/\b(?:later|pause|come back|pick (?:it )?up|save (?:this|progress)|another day|another time|not now|tomorrow)\b/.test(q) && !/\bbank/.test(q)) return 'resume'
      if (/\b(?:miss(?:ing)?|lost|don'?t have|do not have|have not received|haven't received|still waiting for)\b.*\b(?:w-?2|1099|forms?|papers?|documents?|paperwork)\b/.test(q)) return 'missing'
      if (/\b(?:stuck|confused|frustrated|doesn'?t work|not working|can'?t continue|too complicated|don'?t understand|this is hard|not helpful)\b/.test(q)) return 'stuck'
      if (/\b(?:forgot|reset|password|sign.?in link|login code)\b/.test(q) && basic.id === 'password') return 'password'
      if (price || basic.id === 'pricing' || basic.id === 'included') return basic.id === 'included' ? 'included' : 'pricing'
      if (place && (pending === 'country' || previous === 'documents' || previous === 'indiaDocuments')
        && !/pric|fees?|cost|portal|upload|refund|start/.test(q)) return 'documents'
      if (place && /^(?:in |for |the |what about )?(?:us|u\.s\.?|usa|united states|india|uk|canada|united kingdom)$/.test(q)) {
        if (pending === 'account') return 'start'
        return country === 'US' ? 'usa' : country === 'India' ? 'india' : 'services'
      }
      if (/\b(?:what (?:do you|do i|will you|will i) need(?: from me)?|what to (?:bring|gather)|what (?:paperwork|records)|checklist)\b/.test(q) && !/upload|sign ?up|login/.test(q)) return 'documents'
      if (account || first) return account ? 'existing' : 'newClient'
      if (continuation) return 'next'
      if (filingRequest && !/status|refund|document|upload|notice|amend/.test(q)) return 'start'
      if (newYear && /^(?:(?:actually|sorry|i meant|no|not 20\d{2}|for|tax year|year|it'?s|make that)[, ]+)*20\d{2}$/.test(q)) return 'year'
      if (basic.id === 'hello' || basic.id === 'thanks') return basic.id
      return basic.id
    }

    const hint = intent()
    const input = { text, history: history.slice(), area, year, country, previous, hint }
    let language: Interpretation | undefined
    // Keep simple introductions and service availability claims in our approved wording.
    const introduction = /^(?:who are you|(?:who is|what is|about|tell me about) simplicon(?: tax)?|what does simplicon(?: tax)? do|what services (?:do you|does simplicon(?: tax)?) offer)$/.test(q)
    const serviceQuestion = ['services', 'business', 'itin', 'usa', 'india', 'international'].includes(hint)
      && /^(?:(?:do|can) you|(?:does|can) simplicon(?: tax)?) (?:help with|offer|prepare|provide|support|handle)\b/.test(q)
      && !/\b(?:and|or|also|in|translate|explain|why|how|when|where)\b|[?,]/.test(q)
    // Buttons and answers to a yes/no question have a precise meaning in the app.
    const direct = shortcut || selected || introduction || serviceQuestion || (pending && (yes || no)) || continuation || hint === 'year' || hint === 'writtenDiscount'
    if (model && !direct && validDialogue(input)) {
      try {
        language = await model(input)
      } catch { /* Use the browser flow if the loopback service is offline. */ }
    }
    const id = language?.intent && language.intent !== 'clarify' ? language.intent : hint
    const turn = compose(id)
    if (language?.reply && usesFirmVoice(language.reply) && turn.id === language.intent && !['expert', 'outside', 'private'].includes(id)) {
      // A generated answer must never implicitly opt the user into an action.
      // Use the explicit buttons if the reply replaces a yes/no prompt.
      if (pending) pending = undefined
      turn.answer = language.reply
    }
    if (!['expert', 'outside', 'private'].includes(turn.id) && validDialogue(input)) {
      history.push({ user: text, assistant: turn.answer })
      if (history.length > 4) history.shift()
    }
    return turn

    function compose(id: string): Turn {
      const last = previous
      previous = id
      const awaiting = pending
      pending = undefined
      function say(body: string, options?: Choice[], link?: string[]): Turn {
        return reply({ id, answer: body, link }, options)
      }
      function chooseAccount(): Turn {
        if (registered || area === 'workspace') return existing()
        if (area === 'filing') return guide()
        pending = 'account'
        return say('Let’s get your ' + goal + ' started. Do you already have an account with us?', ['existing', 'newClient', 'callback'])
      }
      function existing(): Turn {
        step = 1
        const login = area === 'workspace' ? 'Open' : 'Sign in and open'
        return say(login + ' Getting started for your ' + goal + '. Resume the questionnaire if it’s available. Already submitted it? Open the request in Tickets.', ['next', 'password', 'tickets'], ['Sign in', '/portal'])
      }
      function guide(): Turn {
        if (step <= 1) {
          step = 2
          return say('In Overview and Other items, answer the yes or no questions for your ' + goal + '. The questionnaire saves your answers after sign-in, so you can come back later.', ['next', 'resume', 'callback'])
        }
        if (step === 2) {
          step = 3
          return say('At Bank, enter details in the secure form or choose Provide later. Select Continue to see your document checklist.', ['next', 'bank', 'documents'])
        }
        if (step === 3) {
          step = 4
          return say('Review the checklist, ' + (year ? 'check that Tax year is ' + year : 'confirm the tax year') + ' and choose Submit. That creates a ticket for us to review. You’ll upload files in the ticket.', ['upload', 'tickets', 'missing'])
        }
        return say('Open your ticket to follow the review. Use Activity for questions and Documents for files. We’ll contact you there if we need anything else.', ['tickets', 'upload', 'contact'])
      }

      switch (id) {
        case 'smallTalk': return say('We’re here to help. What’s on your mind?', [])
        case 'outside': return say('We can answer questions about our services and basic tax topics. Is there something about filing or the portal you’d like to ask?', menu)
        case 'year':
        case 'start':
          filing = true
          step = 0
          return chooseAccount()
        case 'existing':
          registered = filing = true
          return existing()
        case 'newClient':
          registered = false
          filing = true
          step = 1
          return say('For your ' + goal + ', complete the five short Tax Organizer screens and choose Proceed. Check your email for a one-time login code, then sign in. You can finish the questionnaire later.', ['next', 'resume', 'callback'], ['Start the organizer', '/portal?mode=signup'])
        case 'shortTime':
          pending = 'call'
          if (last === 'upload' || last === 'tickets') return say('You can return to the ticket later to upload files. If timing is tight, leave us a note in Activity. Would you like to request a call?', ['callback', 'tickets'])
          return say('You can split this up. ' + (registered || area === 'filing'
            ? 'Your signed-in questionnaire saves your answers as you go.'
            : 'If you’re new, finish the five signup screens first. After sign-in, the questionnaire saves your progress.') +
            ' Would you prefer a call' + (filing || year ? ' about your ' + goal : '') + '?', ['callback', registered ? 'existing' : 'newClient', 'resume'])
        case 'duration':
          pending = 'call'
          return say('Signup takes five short screens. You can pause the questionnaire after sign-in. We can confirm how long your ' + goal + ' will take once we know what’s involved. Would you like to request a call?', ['callback', 'resume'])
        case 'contact':
          if (awaiting !== 'discountCall') {
            pending = 'call'
            return say('You can speak with our team. I can help you request a call, or you can send a message through the contact form. Would you like a call?', ['callback', 'discount', 'tickets'], ['Contact us', '/contact'])
          }
          return say('You can request a call with us about the filing fee. Add your phone number and preferred time in the form.', ['pricing'], ['Open callback form', '/contact#discount-call'])
        case 'discount': {
          pending = 'discountCall'
          const topic = topics.get('discount')!
          if (filingRequest && year) return say('For your ' + goal + ', you can start online and finish the questionnaire later after signing in. We can check whether a lower filing fee is available. Would you like to request a call?', ['callback','start','resume'],topic.link ?? undefined)
          if (last === 'discount') {
            const detail = discountFollowup || /how much|percentage|%/.test(q)
              ? 'I don’t have a confirmed discount amount or percentage. We can check what’s available and give you a final quote.'
              : 'Understood. I’ve drafted a question about reducing your filing fee. You can send it in writing or request a call.'
            return say(detail, ['callback', 'pricing'], ['Review discount enquiry', '/contact#discount'])
          }
          const explanation = last === 'contact' || last === 'callback'
            ? 'You can speak with our team about a lower filing fee. We’ll need to confirm whether a discount is available.'
            : topic.answer
          return say(explanation + ' Would you like to request a call about it?', ['callback', 'pricing'], topic.link ?? undefined)
        }
        case 'writtenDiscount':
          return say('You can ask in writing instead. The form includes a question about a lower filing fee. Review it and send it when you’re ready.', ['pricing'], ['Open discount enquiry', '/contact#discount'])
        case 'callback':
          if (awaiting === 'discountCall' || basic.id === 'discount') {
            return say('The callback form includes your question about a filing discount. Add your phone number, preferred time and time zone. You’ll need to submit the form to request the call.', ['pricing'], ['Open callback form', '/contact#discount-call'])
          }
          return say('Open the callback form, add your number and a good time with your time zone, then select Send enquiry. Mention your ' + goal + '. Nothing has been sent from this chat.', ['start', 'tickets'], ['Open callback form', '/contact#callback'])
        case 'continue':
          return filing || year ? chooseAccount() : say('No problem. What would you like to do instead?', menu)
        case 'resume':
          filing = true
          return say('For your ' + goal + ', finish signup and sign in before you pause. The questionnaire saves your answers as you go. When you return, open Getting started and choose Resume Tax Questionnaire if available.', ['existing', 'callback'], ['Open portal', '/portal'])
        case 'next':
          if (awaiting === 'account') return say('New clients start with the five Tax Organizer screens. Returning clients can sign in and open Getting started. Which describes you?', ['newClient', 'existing'])
          if (last === 'upload' || last === 'tickets' || last === 'view') step = 4
          if (last === 'bank') step = 3
          if (last === 'callback') return say('After you send the enquiry, we can follow up using the contact details you entered. I can’t see whether it was sent.', ['contact', 'start'])
          if (!step && area !== 'filing' && !registered) return chooseAccount()
          return guide()
        case 'documents':
        case 'country':
          if (!country) {
            pending = 'country'
            return say('Which country is your ' + goal + ' for? The paperwork depends on where you’re filing.', ['usa', 'india', 'other'])
          }
          if (country === 'UK' || country === 'Canada') return say('For your ' + goal + ', ask us for a checklist specific to your filing. Please share files only through the portal.', ['callback', 'contact'])
          previous = country === 'India' ? 'indiaDocuments' : 'documents'
          return reply(topics.get(previous)!)
        case 'other':
          country = ''
          return say('We also support UK, Canadian and cross-border returns. We can help confirm which records to gather.')
        case 'missing':
          return say('You can gather the records you have now. For a missing W-2, check with your employer. For other missing forms, let us know what’s missing in your ticket’s Activity tab so we can help.')
        case 'stuck':
          return say('Let’s take one step at a time. Is the problem signing in, answering the questionnaire or sharing a file?', ['password', 'organizer', 'upload'])
        case 'decline':
          return say('No problem. We can leave it here or switch topics.', menu)
        case 'expert': return reply(referral)
        case 'unknown':
        case 'clarify':
          if (awaiting === 'account') {
            pending = 'account'
            return say('I didn’t quite follow. For your ' + goal + ', are you new to our portal or have you signed in before?', ['newClient', 'existing', 'contact'])
          }
          if (filing) return say('What part of your ' + goal + ' can we help with?', ['organizer', 'documents', 'callback'])
          return reply(clarify)
        default:
          return reply(topics.get(id) ?? (id === basic.id ? basic : clarify))
      }
    }
  }
}
