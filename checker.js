// Use complete clauses so a matching phrase cannot silently drop a condition.
function clauses(text) {
  return text.split(/(?:[.!?](?=\s|$)|[;\n]|\s+(?:and|but)\s+(?=(?:you|we|they|[\w-]+s?)\s+(?:is|are|can|must|will|costs?|takes?)\b))/i)
    .map(s => s.trim().replace(/^[-*•]\s+/, '').replace(/,$/, ''))
    .filter(s => /[\p{L}\d]/u.test(s))
}

function normalize(text) {
  return text.toLowerCase()
    .replace(/’/g, "'")
    .replace(/\b(can't|cannot)\b/g, 'can not')
    .replace(/\b(is|are|do|does)n't\b/g, '$1 not')
    .replace(/\b(?:at no cost|free of charge)\b/g, 'free')
    .replace(/\b(?:permitted|allowed)\b/g, 'allowed')
    .replace(/\b(?:prohibited|forbidden)\b/g, 'not allowed')
    .replace(/\b(?:a|an|the)\s+/g, '')
    .replace(/\s+/g, ' ').trim()
}

function conflict(a, b) {
  if (a === b) return
  const positive = s => s.replace(/\b(is|are|can|do|does|will) not /, '$1 ')
  if (positive(a) === positive(b)) return 'Opposite polarity'
  // Only treat a changed value as a conflict in a single fixed-value statement.
  const fixed = /\b(?:costs?|takes?|lasts?|is|are|expires? after) [₹$€£]?\d+(?:\.\d+)?\b/
  const number = /\d+(?:\.\d+)?/g
  if (fixed.test(a) && a.match(number).length === 1 &&
      a.replace(number, '#') === b.replace(number, '#') &&
      Number(a.match(number)[0]) !== Number(b.match(number)[0])) {
    return 'Different stated value'
  }
}

function check(reference, answer, required = []) {
  const facts = clauses(reference).map(text => ({ text, key: normalize(text) }))
  const claims = clauses(answer).map(claim => {
    const key = normalize(claim)
    const match = facts.find(f => f.key === key)
    const opposite = facts.find(f => conflict(key, f.key))
    if (match && opposite) {
      return { claim, verdict: 'unsupported', reason: 'Conflicting policy statements',
        evidence: [match.text, opposite.text] }
    }
    if (match) return { claim, verdict: 'supported', reason: 'Normalized match', evidence: [match.text] }
    if (opposite) return { claim, verdict: 'contradicted',
      reason: conflict(key, opposite.key), evidence: [opposite.text] }
    return { claim, verdict: 'unsupported', reason: 'No matching policy clause', evidence: [] }
  })
  // Required facts are explicitly selected by the caller, never inferred.
  const covered = new Set(claims.filter(c => c.verdict === 'supported').map(c => normalize(c.claim)))
  const missing = required.filter(f => !covered.has(normalize(f.trim().replace(/[.!?]$/, ''))))
  return { claims, missing }
}

// Load only on the first semantic check. Reuse the weights across claims and runs.
const NLI_THRESHOLD = 0.95
let modelPromise
async function loadNLI() {
  const node = typeof module !== 'undefined'
  const { AutoTokenizer, AutoModelForSequenceClassification, softmax, env } = node
    ? await import('@huggingface/transformers')
    : await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js')
  env.allowLocalModels = false
  if (node) env.cacheDir = require('node:path').join(__dirname, '.cache')
  const name = 'Xenova/DeBERTa-v3-base-mnli-fever-anli'
  const tokenizer = await AutoTokenizer.from_pretrained(name)
  const model = await AutoModelForSequenceClassification.from_pretrained(name, { dtype: 'q8' })

  return async (premise, hypothesis) => {
    const inputs = tokenizer(premise, { text_pair: hypothesis })
    if (inputs.input_ids.dims[1] > model.config.max_position_embeddings) {
      throw new Error('Sentence pair exceeds the model limit. Split long sentences and retry.')
    }
    const { logits } = await model(inputs)
    const scores = softmax(logits.data)
    const score = Math.max(...scores)
    return { label: model.config.id2label[scores.indexOf(score)], score }
  }
}

// Rank passages by shared words, giving rarer terms more weight.
// Only the retrieval step ignores function words. NLI sees the original clauses.
function evidenceIndex(facts) {
  const terms = text => new Set(text.toLowerCase()
    .replace(/\b(a|an|the|is|are|was|were|be|been|of|in|on|at|to|for|by|and|or|not|no|it|its|we|they|do|does|did|has|have|had)\b/g, ' ')
    .match(/[\p{L}\p{N}]+/gu))
  const frequency = new Map()
  const entries = [...new Set(facts)].map(fact => {
    const words = terms(fact)
    for (const word of words) frequency.set(word, (frequency.get(word) || 0) + 1)
    return { fact, words }
  })

  // Single premises and terse lists like "Open. Closed." lack context for ranking.
  const limit = 3
  const terse = entries.length <= limit && entries.every(entry => entry.words.size <= 1)
  return claim => {
    if (entries.length <= 1 || terse) return entries.map(entry => entry.fact)
    const query = terms(claim)
    const ranked = []
    for (const { fact, words } of entries) {
      let score = 0
      for (const word of query) {
        if (words.has(word)) score += Math.log(1 + entries.length / frequency.get(word))
      }
      if (score > 0) ranked.push({ fact, score })
    }
    ranked.sort((a, b) => b.score - a.score)
    return ranked.slice(0, limit)
      .filter(entry => entry.score >= ranked[0].score / 2)
      .map(entry => entry.fact)
  }
}

async function checkNLI(reference, answer, required = [], predict) {
  if (!predict) {
    modelPromise ??= loadNLI().catch(error => {
      modelPromise = undefined
      throw error
    })
    predict = await modelPromise
  }
  const retrieve = evidenceIndex(clauses(reference))
  const claims = []
  for (const claim of clauses(answer)) {
    const best = {}
    const candidates = retrieve(claim)
    for (const fact of candidates) {
      const { label, score } = await predict(fact, claim)
      if (label !== 'neutral' && score >= NLI_THRESHOLD && score > (best[label]?.score ?? 0)) {
        best[label] = { fact, score }
      }
    }
    const { entailment, contradiction } = best
    if (entailment && contradiction) {
      claims.push({ claim, verdict: 'unsupported', reason: 'Conflicting NLI evidence',
        evidence: [entailment.fact, contradiction.fact] })
    } else if (entailment || contradiction) {
      const { fact, score } = entailment || contradiction
      claims.push({ claim, verdict: entailment ? 'supported' : 'contradicted',
        reason: entailment ? 'NLI entailment' : 'NLI contradiction', score, evidence: [fact] })
    } else {
      claims.push({ claim, verdict: 'unsupported', reason: candidates.length ? 'No decisive NLI evidence' : 'No matching evidence terms',
        evidence: [] })
    }
  }

  // A supported claim must itself imply the required fact, in that direction.
  const missing = []
  for (const fact of required) {
    let covered = false
    for (const claim of claims) {
      if (claim.verdict !== 'supported') continue
      const { label, score } = await predict(claim.claim, fact)
      if (label === 'entailment' && score >= NLI_THRESHOLD) {
        covered = true
        break
      }
    }
    if (!covered) missing.push(fact)
  }
  return { claims, missing }
}

if (typeof module !== 'undefined') {
  module.exports = { check, checkNLI }
  if (require.main === module) {
    const args = process.argv.slice(2)
    const semantic = args[0] === '--nli'
    if (semantic) args.shift()
    const [reference, answer, ...required] = args
    if (answer === undefined) {
      console.error('Usage: node checker.js [--nli] "reference" "answer" ["required fact" ...]')
      process.exitCode = 1
    } else {
      const run = semantic ? checkNLI : check
      Promise.resolve(run(reference, answer, required))
        .then(result => console.log(JSON.stringify(result, null, 2)))
        .catch(error => {
          console.error(error.message)
          process.exitCode = 1
        })
    }
  }
}
