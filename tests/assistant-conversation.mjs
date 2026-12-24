import assert from 'node:assert/strict'
import { conversation } from '../src/assistant/conversation.ts'
import { validDialogue, validReply } from '../src/assistant/language.ts'

const chat = conversation('site')
const discount = conversation('site')
assert.equal((await discount('an I talk to a person ?')).id, 'contact')
assert.match((await discount('I need discounts.')).answer, /speak with our team/)
const lowerFee = await discount('Discount on filing price')
assert.equal(lowerFee.id, 'discount')
assert.equal(lowerFee.link[1], '/contact#discount')
assert.match((await discount('How much?')).answer, /don’t have a confirmed discount/)
assert.equal((await discount('yes')).link[1], '/contact#discount-call')
for (const q of ['Any discount?', 'Can you do a better price?', 'Are there any student discounts?',
  'Am I eligible for a discount?', 'Can you take 20% off?', 'This is too expensive', 'Please reduce the filing cost']) {
  const flow = conversation('workspace')
  assert.equal((await flow(q)).id, 'discount', q)
  assert.equal((await flow('No thanks')).link[1], '/contact#discount')
}
assert.equal((await discount('Can someone call me about discounts?')).link[1], '/contact#discount-call')
assert.equal((await discount('Can I deduct my discounted filing fee?')).id, 'expert')
assert.equal((await discount('Discounts for demo@example.invalid')).id, 'private')
assert.equal((await discount('What are your normal filing fees?')).id, 'pricing')
assert.equal((await conversation('site')('Request a call')).link[1], '/contact#callback')
assert.equal((await chat('hello')).id, 'hello')
const start = await chat('I have to file for 2025')
assert.match(start.answer, /2025.*account/)
assert.match(start.answer, /account with us/)
const busy = await chat('I do not have so much of time')
assert.equal(busy.id, 'shortTime')
assert.match(busy.answer, /saves your progress.*call.*2025/)
assert.doesNotMatch(busy.answer, /pric|fees/i)
assert.ok(busy.choices.includes('Request a call'))
const callback = await chat('Yes, please')
assert.deepEqual(callback.link, ['Open callback form', '/contact#callback'])
assert.match(callback.answer, /2025/)
assert.equal((await chat('How much do you charge?')).id, 'pricing')

for (const phrase of ['no time', 'I’m in a hurry', 'I dont have time', 'I am very busy', 'I only have 10 minutes', 'I need it done quickly']) {
  const c = conversation('site')
  await c('I need to file my taxes for 2025')
  assert.equal((await c(phrase)).id, 'shortTime', phrase)
  assert.match((await c('no')).answer, /2025.*account/)
  assert.equal((await c('no')).id, 'newClient')
}
const first = conversation('site')
await first('I want to file my return for 2025')
assert.match((await first('actually 2024')).answer, /2024/)
assert.equal((await first('I’m new')).link[1], '/portal?mode=signup')
assert.match((await first('what next?')).answer, /Overview/)
assert.match((await first('then what?')).answer, /Provide later/)
assert.match((await first('What happens next?')).answer, /2024.*Submit/)
assert.match((await first('done')).answer, /Activity/)
assert.equal((await first('I am missing my W2')).id, 'missing')
assert.equal((await first('How much time will I need?')).id, 'duration')
assert.equal((await first('Can you file for me?')).id, 'expert')
assert.equal((await first('Can I claim dependents?')).id, 'expert')
const second = conversation('auth')
await second('start filing')
assert.equal((await second('yes')).id, 'existing')
assert.equal((await second('forgot my password')).id, 'password')
assert.match((await second('What do I need?')).answer, /country/)
assert.equal((await second('United States')).id, 'documents')
assert.equal((await second('what about India?')).id, 'indiaDocuments')
assert.equal((await second('How do I upload documents?')).id, 'upload')
assert.equal((await second('Can I do it later?')).id, 'resume')
assert.doesNotMatch((await conversation('site')('I am busy')).answer, /202[45]/)
assert.match((await conversation('workspace')('Start filing')).answer, /Getting started/)
assert.match((await conversation('filing')('what happens next?')).answer, /Overview/)
const calls = []
const local = conversation('site', async input => {
  calls.push(input)
  return input.hint === 'start' ? { intent: 'start', reply: 'Have you signed up for your 2025 filing?' }
    : { intent: 'shortTime', reply: 'You can finish the questionnaire after work.' }
})
for (const q of ['name@example.invalid', '000-00-0000', 'My password is fake', 'Code: 1234']) {
  assert.equal((await local(q)).id, 'private')
}
assert.equal((await local('What do I owe?')).id, 'expert')
assert.equal(calls.length, 0)
const open = await local('I have to file for 2025')
assert.equal(open.answer, 'Have you signed up for your 2025 filing?')
assert.equal((await local('My calendar is packed from dawn to dusk')).answer, 'You can finish the questionnaire after work.')
assert.deepEqual(calls[1].history, [{ user: 'I have to file for 2025', assistant: open.answer }])
assert.equal(calls[1].year, '2025')
assert.equal(calls[1].previous, 'start')
assert.equal(validDialogue(calls[1]), true)
assert.equal(validDialogue({...calls[1], text:'My phone number is 555-000-0000'}), false)
assert.equal(validDialogue({...calls[1], history:[{user:'name@example.invalid',assistant:'Hello'}]}), false)
assert.equal(validDialogue({...calls[1], text:'Can you tell me what an ITIN is in Hindi?'}), true)
for (const reply of ['Simplicon offers business tax preparation.', 'SIMPLICON’s team can help.', 'The firm prepares business tax returns.']) {
  assert.equal(validReply(reply, calls[1], ''), false)
  const generated = conversation('workspace', async () => ({ intent: 'business', reply }))
  assert.match((await generated('I run a business. What are my options?')).answer, /^We prepare business tax returns\./)
}
const firstPerson = 'We can help with your business return.'
assert.equal(validReply(firstPerson, calls[1], ''), true)
const generated = conversation('site', async () => ({ intent: 'business', reply: firstPerson }))
assert.equal((await generated('I run a business. What are my options?')).answer, firstPerson)
const company = conversation('site', async () => ({ intent: 'outside', reply: '' }))
for (const question of ['Who is Simplicon?', 'Tell me about Simplicon', 'What does Simplicon do?', 'Does Simplicon offer business tax preparation?']) {
  assert.match((await company(question)).answer, /^We /, question)
}
assert.match((await company('Does Simplicon help with ITIN applications?')).answer, /We can help you apply/)
for (const text of ['We offer discounts','I will call you', 'Visit https://example.org', 'That costs $800','Save 20%', 'You will hear back in 2 hours']) {
  assert.equal(validReply(text, calls[1], ''), false)
}
await local('Request a call', true)
assert.equal(calls.length, 2)
for (let i = 0; i < 6; i++) await local('Can we talk tomorrow?')
assert.equal(calls.at(-1).history.length, 4)
const offline = conversation('site', async () => { throw Error('Offline') })
assert.equal((await offline('What is the weather?')).id, 'unknown')
assert.equal((await offline('I need a filing discount')).id, 'discount')
for (const id of ['expert', 'outside']) {
  const blocked = conversation('site', async () => ({ intent: id, reply: 'Unverified output' }))
  const response = await blocked('Can you help with something else?')
  assert.equal(response.id, id)
  assert.doesNotMatch(response.answer, /Unverified/)
}
console.log('Passed conversation flows, follow-ups, privacy checks, model isolation and offline fallback.')
