const test = require('node:test')
const assert = require('node:assert/strict')
const { check } = require('./checker')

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
