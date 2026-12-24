const ignore = new Set('a about an and are at be can could do does for from get help how i in is it me my of on or please simplicon tax taxes the to want what when where which with you your'.split(' '))

export function features(question: string) {
  const text = question.toLowerCase()
    .replace(/\b(which|what) (documents|files|forms|paperwork)\b/g, 'checklist $2')
    .replace(/\bcan you help (with )?filing\b/g, 'services')
    .replace(/\bwhat does simplicon( tax)? do\b/, 'services')
    .replace(/^(what is|who is|about|tell me about) simplicon( tax)?\??$/, 'companyinfo')
    .replace(/\b1040[ -]?nr\b/g, '1040nr')
    .replace(/\b(w|1099)[ -]?(\d|nec|int|div|g|b)\b/g, '$1$2')
    .replace(/\bsign[ -]?in\b|\blog[ -]?in\b/g, 'login')
    .replace(/\bsign[ -]?up\b/g, 'signup')
    .replace(/\bu\.s\.?\b/g, 'us')
  return Array.from(new Set(text.match(/[a-z0-9]+/g))).filter(word => !ignore.has(word))
}

export function probabilities(words: string[], weights: Record<string, number[]>, size: number) {
  const scores = Array<number>(size).fill(0)
  for (const word of words) {
    if (!Object.prototype.hasOwnProperty.call(weights, word)) continue
    weights[word].forEach((value, i) => { scores[i] += value })
  }
  const max = Math.max(...scores)
  const exp = scores.map(score => Math.exp(score - max))
  const sum = exp.reduce((a, b) => a + b)
  return exp.map(value => value / sum)
}
