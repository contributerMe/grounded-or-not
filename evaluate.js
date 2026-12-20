const { check, checkNLI } = require('./checker')

// Fictional passages keep the reference as the only source of truth.
// Each answer contains one claim so we can focus on the verdict.
const examples = [
  {
    reference: 'The Luma observatory first opened in 1984. Its main telescope is on the eastern ridge.',
    supported: 'The opening year of the Luma observatory was 1984.',
    contradicted: 'The Luma observatory first opened in 1985.',
    unsupported: 'The main telescope was installed in 1984.'
  },
  {
    reference: 'The Nera moth is nocturnal. Its larvae feed on reeds.',
    supported: 'The Nera moth is nocturnal.',
    contradicted: 'The Nera moth is not nocturnal.',
    unsupported: 'Adult Nera moths feed on reeds.'
  },
  {
    reference: 'In the 2012 final, Mira defeated Sol. The match lasted three hours.',
    supported: 'Sol lost the 2012 final to Mira.',
    contradicted: 'Sol defeated Mira in the 2012 final.',
    unsupported: 'Mira won the 2012 semifinal against Sol.'
  },
  {
    reference: 'The Vela archive does not store photographs. Its oldest maps date from 1750.',
    supported: 'No photographs are kept in the Vela archive.',
    contradicted: 'The Vela archive stores photographs.',
    unsupported: 'The Vela archive was founded in 1750.'
  },
  {
    reference: 'Some of the Orin islands have glaciers. The largest island is 42 kilometres long.',
    supported: 'At least one Orin island has a glacier.',
    contradicted: 'The largest island is 24 kilometres long.',
    unsupported: 'All of the Orin islands have glaciers.'
  }
]

const labels = ['supported', 'contradicted', 'unsupported']
async function evaluate(run) {
  let correct = 0
  let falseApprovals = 0
  for (const example of examples) {
    // Mix in the other passages without changing any expected verdicts.
    const reference = process.argv.includes('--distractors')
      ? examples.map(item => item.reference).join(' ')
      : example.reference
    for (const expected of labels) {
      const answer = example[expected]
      const { claims } = await run(reference, answer)
      const actual = claims.map(c => c.verdict).join(', ') || 'no claims'
      if (actual === expected) {
        correct++
      } else {
        console.log(`${answer}\n  Expected ${expected}, got ${actual}`)
      }
      if (expected !== 'supported' && claims.some(c => c.verdict === 'supported')) {
        falseApprovals++
      }
    }
  }

  console.log(`Correct verdicts: ${correct}/${examples.length * labels.length}`)
  console.log(`False approvals: ${falseApprovals}/${examples.length * (labels.length - 1)}`)
}

evaluate(process.argv.includes('--nli') ? checkNLI : check).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
