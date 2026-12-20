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

// Asymmetric cutoffs tuned on dev checks: q8 DeBERTa hedges on short paraphrases
// (e.g. "Pickup is free" → "free of charge" ≈ 0.73), while false contradictions
// (e.g. "some" vs "all" ≈ 0.91) still need a stricter bar.
const ENTAILMENT_THRESHOLD = 0.70
const CONTRADICTION_THRESHOLD = 0.95
let modelPromise
async function transformers() {
  const node = typeof module !== 'undefined'
  const runtime = node
    ? await import('@huggingface/transformers')
    : await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js')
  const { env } = runtime
  env.allowLocalModels = false
  if (node) env.cacheDir = require('node:path').join(__dirname, '.cache')
  return runtime
}

async function loadNLI() {
  const { AutoTokenizer, AutoModelForSequenceClassification, softmax } = await transformers()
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

let encoderPromise
async function loadEncoder() {
  const { pipeline } = await transformers()
  return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' })
}

async function embed(texts) {
  encoderPromise ??= loadEncoder().catch(error => {
    encoderPromise = undefined
    throw error
  })
  const encoder = await encoderPromise
  const output = await encoder(texts, { pooling: 'mean', normalize: true })
  return output.tolist()
}

async function evidenceIndex(facts, encode) {
  const unique = [...new Set(facts)]
  if (unique.length <= 1) return () => unique

  // Bound memory for long documents and reuse the vectors across all claims.
  const vectors = []
  for (let i = 0; i < unique.length; i += 16) {
    vectors.push(...await encode(unique.slice(i, i + 16)))
  }

  return async claim => {
    const [query] = await encode([claim])
    // Unit vectors make the dot product equal to cosine similarity.
    const ranked = vectors.map((vector, i) => ({
      fact: unique[i],
      similarity: vector.reduce((sum, value, j) => sum + value * query[j], 0)
    })).sort((a, b) => b.similarity - a.similarity)
    const cutoff = Math.max(0.35, ranked[0].similarity * 0.75)
    return ranked.slice(0, 3).filter(item => item.similarity >= cutoff).map(item => item.fact)
  }
}

// Load DeBERTa only if retrieval actually finds a candidate.
async function predictPair(premise, hypothesis) {
  modelPromise ??= loadNLI().catch(error => {
    modelPromise = undefined
    throw error
  })
  const predict = await modelPromise
  return predict(premise, hypothesis)
}

// Cache in-flight work too. A failed inference must be retryable.
function remember(run) {
  const entries = new Map()
  return (...args) => {
    const key = JSON.stringify(args)
    if (entries.has(key)) return entries.get(key)
    if (entries.size >= 128) entries.delete(entries.keys().next().value)
    const pending = Promise.resolve().then(() => run(...args)).catch(error => {
      if (entries.get(key) === pending) entries.delete(key)
      throw error
    })
    entries.set(key, pending)
    return pending
  }
}

// Keep only the current reference in memory. Never persist user text to disk.
let current
async function sessionFor(reference, predict, encode) {
  if (current?.reference === reference && current.predict === predict && current.encode === encode) {
    return current.ready
  }
  const ready = evidenceIndex(clauses(reference), encode).then(retrieve => ({
    retrieve: remember(retrieve),
    infer: remember(predict)
  }))
  current = { reference, predict, encode, ready }
  try {
    return await ready
  } catch (error) {
    if (current?.ready === ready) current = undefined
    throw error
  }
}

async function checkNLI(reference, answer, required = [], predict = predictPair, encode = embed) {
  const parts = clauses(answer)
  if (!parts.length) return { claims: [], missing: [...required] }
  const { retrieve, infer } = await sessionFor(reference, predict, encode)
  const claims = []
  for (const claim of parts) {
    const best = {}
    let topCandidate
    const candidates = await retrieve(claim)
    for (const fact of candidates) {
      const { label, score } = await infer(fact, claim)
      if (!topCandidate || score > topCandidate.score) {
        topCandidate = { label, score }
      }
      const threshold = label === 'entailment' ? ENTAILMENT_THRESHOLD : CONTRADICTION_THRESHOLD
      if (label !== 'neutral' && score >= threshold && score > (best[label]?.score ?? 0)) {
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
      const reason = candidates.length
        ? `No decisive NLI evidence (best: ${topCandidate.label} ${topCandidate.score.toFixed(3)})`
        : 'No similar evidence found'
      claims.push({ claim, verdict: 'unsupported', reason, evidence: [] })
    }
  }

  // A supported claim must itself imply the required fact, in that direction.
  const missing = []
  for (const fact of required) {
    let covered = false
    for (const claim of claims) {
      if (claim.verdict !== 'supported') continue
      const { label, score } = await infer(claim.claim, fact)
      if (label === 'entailment' && score >= ENTAILMENT_THRESHOLD) {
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
