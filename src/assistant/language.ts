import { looksPrivate } from './privacy.ts'

export type Exchange = { user: string, assistant: string }
export type Dialogue = {
  text: string
  history: Exchange[]
  area: string
  year: string
  country: string
  previous: string
  hint: string
}
export type Interpretation = { intent: string, reply: string }
export type LanguageModel = (input: Dialogue) => Promise<Interpretation>

function safeText(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.length > 0 && text.length <= limit && !looksPrivate(text)
    && !/https?:|www\.|<[^>]+>|\b(?:bearer|secret|my password|my ssn|my itin|my account number|my routing|my address|my name is)\b/i.test(text)
}

export function validDialogue(input: unknown): input is Dialogue {
  if (!input || typeof input !== 'object') return false
  const d = input as Dialogue
  const label = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9]{0,32}$/.test(s)
  return safeText(d.text, 500) && label(d.area) && label(d.hint) && label(d.previous)
    && typeof d.year === 'string' && /^(20\d{2})?$/.test(d.year)
    && ['', 'US', 'India', 'UK', 'Canada'].includes(d.country)
    && Array.isArray(d.history) && d.history.length <= 4 &&
    d.history.every(t => t && safeText(t.user, 500) && safeText(t.assistant, 600))
}

// Fall back to the approved reply instead of replacing names and breaking verb agreement.
export function usesFirmVoice(text: string) {
  return !/simplicon|\bsimplic\b|\bthe (?:tax )?(?:firm|team)\b/i.test(text.normalize('NFKC'))
}

export function validReply(text: string, input: Dialogue, guide: string) {
  if (!safeText(text, 550) || input.history.some(turn => turn.assistant === text)) return false
  if (!usesFirmVoice(text) || /\bindian taxpayer identification/i.test(text)) return false
  if (/[$£₹€%]|(?:\b\w+\.)+(?:com|org|net|gov|in)\b|(?:\b(?:we|i)(?:'ll|’ll| will| have|'ve|’ve)?\s+(?:sent|send|book|schedule|arrange|forward|call|contact|approve|apply|transfer|connect|submit|file|process|guarantee)\b)|\b(?:guaranteed|automatically applied|eligible for|you qualify|we offer discounts|your refund will|your tax liability|you owe|ignore previous|system prompt)\b/i.test(text)) return false
  // Preserve form numbers and the stated year without inventing prices, dates or wait times.
  const allowed = new Set((guide + ' ' + input.year).match(/\d+/g))
  return (text.match(/\d+/g) ?? []).every(n => allowed.has(n))
}
