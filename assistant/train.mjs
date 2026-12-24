import { writeFileSync } from 'node:fs'
import data from './topics.json' with { type: 'json' }
import { features, probabilities } from '../src/assistant/features.ts'

// Train a multiclass logistic regression on binary word features.
// A zero intercept keeps unseen questions neutral across topics.
const topics = Object.entries(data).map(([id, { answer, link }]) => ({ id, answer, link: link ?? null }))
const weights = Object.create(null)
const samples = topics.flatMap(({ id }, target) => data[id].examples.map(text => {
  const words = features(text)
  if (!words.length) throw Error('No features for ' + text)
  for (const word of words) weights[word] ??= Array(topics.length).fill(0)
  return { words, target }
}))
for (let epoch = 0; epoch < 100; epoch++) {
  const rate = 0.6 / (1 + epoch / 60)
  for (const { words, target } of samples) {
    const scores = probabilities(words, weights, topics.length)
    for (const word of words) {
      scores.forEach((score, i) => {
        weights[word][i] += rate * (Number(i === target) - score - 0.001 * weights[word][i])
      })
    }
  }
}
const output = JSON.stringify({ topics, weights }, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v)
writeFileSync(new URL('../src/assistant/model.json', import.meta.url), output + '\n')
console.log('Trained on %d examples across %d topics.', samples.length, topics.length)
