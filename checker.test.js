const test = require('node:test')
const assert = require('node:assert/strict')
const { check, checkNLI } = require('./checker')

const policy = 'Pickup is free. Delivery costs ₹50. Returns are not allowed. A receipt is required.'
const examples = [
  ['Supported', 'Pickup is free of charge.', ['supported']],
  ['Unsupported benefit', 'Customers get a free tote bag.', ['unsupported']],
  ['Mixed', 'Pickup is free and delivery costs ₹80. We offer coupons.',
    ['supported', 'contradicted', 'unsupported']],
  ['Contradiction', 'Returns are permitted.', ['contradicted']],
  ['Off topic', 'Mars has two moons.', ['unsupported']],
]
for (const [name, answer, expected] of examples) {
  test(name, () => assert.deepEqual(check(policy, answer).claims.map(c => c.verdict), expected))
}

test('Cites the original clause and flags an omitted requirement', () => {
  const result = check(policy, 'Pickup is free.', ['Pickup is free.', 'A receipt is required.'])
  assert.deepEqual(result.claims[0].evidence, ['Pickup is free'])
  assert.deepEqual(result.missing, ['A receipt is required.'])
})

for (const [reference, answer, expected] of [
  ['Delivery is free for members.', 'Delivery is free.', 'unsupported'],
  ['You pay us.', 'We pay you.', 'unsupported'],
  ['Pickup is free. Pickup is not free.', 'Pickup is free.', 'unsupported'],
  ['Delivery costs $5.50.', 'Delivery costs $5.75.', 'contradicted'],
  ['Delivery costs $50.', 'Delivery costs ₹50.', 'unsupported'],
  ['Returns are prohibited.', "Returns aren't allowed.", 'supported'],
  ['', 'Pickup is free.', 'unsupported'],
]) {
  test(reference + ' → ' + answer, () => {
    assert.deepEqual(check(reference, answer).claims.map(c => c.verdict), [expected])
  })
}
test('Empty answer has no claims', () => assert.deepEqual(check(policy, '').claims, []))
test('Repeated evidence does not create a conflict', () => {
  assert.equal(check('Pickup is free. Pickup is free.', 'Pickup is free.').claims[0].verdict, 'supported')
})

// Inject predictions to test the decision logic without downloading the model.
test('NLI uses original wording and checks requirements against supported claims', async () => {
  const pairs = []
  const predict = async (premise, hypothesis) => {
    pairs.push([premise, hypothesis])
    return { label: 'entailment', score: 0.99 }
  }
  const result = await checkNLI('Pickup is free of charge.', 'Pickup costs nothing.', ['Pickup is free'], predict)
  assert.deepEqual(pairs, [['Pickup is free of charge', 'Pickup costs nothing'], ['Pickup costs nothing', 'Pickup is free']])
  assert.deepEqual(result.missing, [])
  assert.equal(result.claims[0].verdict, 'supported')
})

test('NLI keeps contradictions, neutral results and uncertain predictions distinct', async () => {
  const predictions = [
    { label: 'contradiction', score: 0.99 },
    { label: 'neutral', score: 0.99 },
    { label: 'entailment', score: 0.55 }
  ]
  const result = await checkNLI('A.', 'B. C. D.', ['B'], async () => predictions.shift())
  assert.deepEqual(result.claims.map(c => c.verdict), ['contradicted', 'unsupported', 'unsupported'])
  assert.equal(result.claims[2].reason, 'No decisive NLI evidence (best: entailment 0.550)')
  assert.deepEqual(result.missing, ['B'])
})

test('NLI reports both excerpts when high scoring evidence conflicts', async () => {
  const predict = async premise => ({
    label: premise === 'Open' ? 'entailment' : 'contradiction', score: 0.99
  })
  const { claims } = await checkNLI('Open. Closed.', 'Open.', [], predict, texts => texts.map(() => [1, 0]))
  assert.equal(claims[0].verdict, 'unsupported')
  assert.deepEqual(claims[0].evidence, ['Open', 'Closed'])
})

test('Unrelated sentences cannot override a relevant paraphrase', async () => {
  const seen = []
  const predict = async premise => {
    seen.push(premise)
    return { label: 'entailment', score: 0.99 }
  }
  const encode = texts => texts.map(text => text === 'A receipt is required' ? [0, 1] : [1, 0])
  const result = await checkNLI('Pickup is free. A receipt is required.', 'Collection costs nothing.', [], predict, encode)
  assert.deepEqual(seen, ['Pickup is free'])
  assert.equal(result.claims[0].verdict, 'supported')
})

test('Long references are batched, deduplicated and embedded once for multiple claims', async () => {
  const facts = Array.from({ length: 200 }, (_, i) => 'Station ' + i + ' has a platform')
  const target = 'Riverton station has a platform'
  const seen = []
  const predict = async premise => {
    seen.push(premise)
    return { label: 'neutral', score: 0.99 }
  }
  const encoded = []
  const encode = texts => {
    assert.ok(texts.length <= 16)
    encoded.push(...texts)
    return texts.map(text => text === target ? [1, 0] : [0, 1])
  }
  await checkNLI([...facts, target, target].join('. '), 'Riverton station has a platform. Station platform.', [], predict, encode)
  assert.deepEqual(encoded, [...facts, target, target, 'Station platform'])
  assert.deepEqual(seen, [target, ...facts.slice(0, 3)])
})

test('Skip NLI when even the closest reference is unrelated', async () => {
  const result = await checkNLI('The lake is deep. The park is green.', 'The sun is hot.', [],
    () => assert.fail('No relevant premise'),
    texts => texts.map(text => text === 'The sun is hot' ? [1, 0] : [0, 1]))
  assert.equal(result.claims[0].verdict, 'unsupported')
})

test('Retrieval keeps negation in the evidence sent to NLI', async () => {
  const seen = []
  await checkNLI('The gate is open. The gate is not open. Rain is likely.', 'The gate is open.', [], premise => {
    seen.push(premise)
    return { label: 'neutral', score: 0.99 }
  }, texts => texts.map(text => text === 'Rain is likely' ? [0.6, 0.8] : [1, 0]))
  assert.deepEqual(seen, ['The gate is open', 'The gate is not open'])
})

test('Local models retrieve a paraphrase with no shared content words',
  { skip: !process.env.TEST_MODELS }, async () => {
    const reference = 'The physician purchased an automobile. A receipt is required.'
    const { claims } = await checkNLI(reference, 'A doctor bought a car.')
    assert.equal(claims[0].verdict, 'supported')
    assert.deepEqual(claims[0].evidence, ['The physician purchased an automobile'])
  })

test('Repeated checks share work, edited answers reuse the reference, and edits invalidate it', async () => {
  const encoded = []
  const pairs = []
  const encode = texts => {
    encoded.push(texts)
    return texts.map(() => [1, 0])
  }
  const predict = (a, b) => {
    pairs.push([a, b])
    return { label: 'entailment', score: 0.99 }
  }
  const run = (ref, answer, required = []) => checkNLI(ref, answer, required, predict, encode)
  const ref = 'One. Two.'
  const [first, second] = await Promise.all([run(ref, 'Alpha'), run(ref, 'Alpha')])
  first.claims[0].evidence.pop()
  assert.deepEqual(second.claims[0].evidence, ['One'])
  await run(ref, 'Alpha. Beta.', ['Gamma'])
  assert.deepEqual(encoded, [['One', 'Two'], ['Alpha'], ['Beta']])
  assert.deepEqual(pairs, [['One', 'Alpha'], ['Two', 'Alpha'], ['One', 'Beta'], ['Two', 'Beta'], ['Alpha', 'Gamma']])
  const changed = await run('Three. Four.', 'Alpha')
  assert.deepEqual(changed.claims[0].evidence, ['Three'])
  assert.deepEqual(encoded.slice(-2), [['Three', 'Four'], ['Alpha']])
})

test('Failed reference, query and NLI computations can be retried', async () => {
  let attempts = 0
  const encode = texts => {
    if ([1, 3].includes(++attempts)) throw Error('encoder unavailable')
    return texts.map(() => [1, 0])
  }
  let failed = false
  const predict = () => {
    if (!failed) {
      failed = true
      throw Error('model unavailable')
    }
    return { label: 'neutral', score: 0.99 }
  }
  const run = () => checkNLI('One. Two.', 'Three.', [], predict, encode)
  await assert.rejects(run, /encoder unavailable/)
  await assert.rejects(run, /encoder unavailable/)
  await assert.rejects(run, /model unavailable/)
  assert.equal((await run()).claims[0].verdict, 'unsupported')
})

test('The prediction cache evicts old pairs and separates different predictors', async () => {
  let calls = 0
  const predict = () => {
    calls++
    return { label: 'neutral', score: 1 }
  }
  const run = text => checkNLI('One', text, [], predict)
  await run(Array.from({ length: 129 }, (_, i) => String(i)).join('. '))
  await run('128')
  assert.equal(calls, 129)
  await run('0')
  assert.equal(calls, 130)
  const other = await checkNLI('One', '0', [], () => ({ label: 'contradiction', score: 1 }))
  assert.equal(other.claims[0].verdict, 'contradicted')
})
