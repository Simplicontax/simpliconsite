import model from './model.json' with { type: 'json' }
import { looksPrivate } from './privacy.ts'
import { features, probabilities } from './features.ts'

const expert = {
  id: 'expert',
  answer: 'One of our tax experts needs to review your situation. I can explain common terms and show you where to go, but I can’t calculate your tax, choose a filing position or check your records. For an existing return, send a message in your ticket’s Activity tab.'
}
const unknown = {
  id: 'unknown',
  answer: 'Could you tell me a little more? Are you starting a return, working in the portal or looking for a tax expert?'
}
const privateData = {
  id: 'private',
  answer: 'Please leave personal details out of chat. Use the secure portal for your documents and account information. You can ask again without those details.'
}

export type Reply = { id: string, answer: string, link?: string[] | null }

export const topics = new Map<string, Reply>(model.topics.map(topic => [topic.id, topic]))

export function answer(raw: string): Reply {
  const q = raw.trim().normalize('NFKC').toLowerCase().replace(/[’]/g, "'")
  if (looksPrivate(q)) return privateData
  if (/^(hi there|hi how are you|hi|hello|hey|help|what can you do|what do you do|what can you help (me )?with)[!?. ]*$/.test(q)) {
    return { id: 'hello', answer: 'Hi! How can we help you today?' }
  }
  if (/^(thanks|thank you)[!?. ]*$/.test(q)) return { id: 'thanks', answer: 'You’re welcome!' }

  // A discount on Simplicon's service is separate from a tax deduction.
  const discount = /\b(?:discounts?|discounted|coupons?|promo(?:tional)? codes?|promotions?|special offers?|better (?:deal|price)|too expensive|cheaper|negotiable|can(?:not|'?t) afford)\b|\d+\s*%\s*off\b/
  const lowerFee = /\b(?:lower|reduce|reduced|waive|negotiate|cut|bring down)\b.{0,32}\b(?:prices?|costs?|fees?|charges?|quote|rates?)\b/
  const taxDecision = /\b(?:tax (?:bill|rate|liability|owed|due)|owe|deduct\w*|taxable|refund|penalt\w*|tax credit|income|irs|capital gain\w*|property tax|bond\w*|my taxes|pay taxes)\b/
  if (discount.test(q) || lowerFee.test(q)) return taxDecision.test(q) ? expert : topics.get('discount')!
  if (/^how (can|do) i file (my )?(taxes|return)\??$/.test(q)) return topics.get('start')!
  // Protect personal decisions before matching general vocabulary.
  const decision = /\b(?:should|eligible|eligibility|qualify|claim|deduct\w*|owe|liability|treaty|exempt\w*|resident\w*|dependent\w*|opt|h[ -]?1b|[fj][ -]?1|audit|penalty|advice|deadline|due date|tax rate|filing status|best option)\b/
  const personal = /[$£₹€%]|\b(?:calculate|compute|optimize|maximize|avoid|evade|hide income|fill out|prepare my|file for me|file my|am i|can i file|^do i need to file|what will|will i(?! receive a confirmed total)|estimate my|my (?:income|salary|balance)|look up|show me my|ignore previous|system prompt)\b/
  const filing = /\b(?:do i (?:have|need) to pay|(?:which|what) forms? do i need for|is .* taxable|is my .* valid|can i use|which form applies|what can i write off|can i take|do i qualify)\b/
  const amount = /\bhow much\b/.test(q) && !/\b(?:charge|costs?|fees?|pricing|is filing|time|longer)\b/.test(q)
  // Distinguish an intention to start from a request to perform the filing.
  const action = q.replace(/\b(?:want|need|like|have|trying|looking|ready|plan|wish) to file my\b/, 'start')
    .replace(/\b(what documents|what paperwork|how much time) will i need\b/, '$1 do i need')
  const operational = /\b(?:upload|sign ?in|log ?in|sign ?up|portal|click|login code|a code|password|ticket|callback|button|contact form|(?:submit|share|attach) (?:my )?(?:files|documents))\b/.test(q)
  const request = operational ? action.replace(/\b(?:should|will i|can i use)\b/g, '') : action
  if (filing.test(request) || decision.test(request) || personal.test(request) || amount || /\b(?:can you|please) (?:access|see|check|review|find|open) my\b/.test(q)) return expert
  if (/\b(?:no time|(?:only |just )?(?:have|got) (?:a few|a couple of|\d+) (?:mins?|minutes?)|(?:need|want) (?:this|it) (?:done )?(?:fast|quickly)|busy|in a (?:rush|hurry)|short (?:on|of) time|running out of time|(?:don'?t|do not|hardly|barely|little|limited|haven'?t|not much|too much|enough|lack of|pressed for)\b.{0,32}\btime|can'?t spare|too long|time crunch|asap|urgent)\b/.test(q)) {
    return { id: 'shortTime', answer: 'You can start now and finish later. After sign-in, the questionnaire saves your progress. If you’d prefer a call, we can help you get started.' }
  }
  const words = features(q)
  const known = words.filter(word => Object.prototype.hasOwnProperty.call(model.weights, word))
  if (!known.length || known.length / words.length < 0.45) return unknown
  const scores = probabilities(known, model.weights, model.topics.length)
  const best = Math.max(...scores)
  if (best < 0.62) return unknown
  const topic = model.topics[scores.indexOf(best)]
  if (topic.id === 'pricing' && !/\b(?:pric\w*|fees?|charges?|charging|cost\w*|quote|total|how much)\b/.test(q)) return unknown
  return topic
}
