# Grounded or not?

Check a support answer against a short English policy. Each claim gets a verdict, a reason and any matching evidence. Everything runs locally with no API keys or dependencies.

## Try it

Open **index.html** in a browser, or run this from the project directory with Node.js 18+.

```sh
node checker.js "Pickup is free. Delivery costs ₹50. A receipt is required." "Pickup is free of charge and delivery costs ₹80. We offer coupons." "A receipt is required."
```

| Claim | Verdict | Why |
| --- | --- | --- |
| Pickup is free of charge | Supported | “Pickup is free” means the same thing under a phrase rule. |
| Delivery costs ₹80 | Contradicted | The policy says ₹50. |
| We offer coupons | Unsupported | The policy says nothing about coupons. |

The receipt requirement is also missing. The first two arguments are the reference and answer. Each extra argument marks a policy fact the answer must include. Without that list the checker makes no assumptions about completeness.

## How it works

1. Split sentences, lines, semicolons and simple joined clauses with their own subjects.
2. Normalize case, articles, common contractions and a small set of equivalent phrases. Compare complete clauses in order. This keeps “free for members” from supporting an unconditional promise of free delivery.
3. Look for opposite polarity or a different number in an otherwise identical fixed-value statement. When both supporting and conflicting evidence exist, return unsupported with both excerpts for review.
4. Report any requested fact that lacks a supported match.

The exported function is `check(reference, answer, required = [])`. It returns `{ claims, missing }`. Run **node --test** for the five example cases and regression tests.

## Semantic evaluation

Run `node evaluate.js` to see missed cases and compare checker versions. Five fictional passages each have one supported claim, one contradiction and one claim with insufficient evidence. The expected labels are used only for scoring. Each call to the checker receives just the passage and a single answer.

The original rules got 8 of 15 verdicts right. They recognized 1 of 5 supported claims, 2 of 5 contradictions and all 5 claims with insufficient evidence. They falsely approved 0 of the 10 claims that lacked support. This small sample illustrates failure modes and cannot estimate accuracy on Wikipedia.

Unlike `node --test`, this command reports mistakes without failing the run so we can compare results before and after a change.

## Limits and next step

Unsupported means the rules could not verify the claim. It may still be true. For example, “We charge nothing for pickup” misses “Pickup is free.” Shared subjects, abbreviations, conditional statements and multiple amounts can confuse the rules. A changed number is only a heuristic for conflict. The checker cannot reason about overlapping ranges.

With more time I would build a labeled set of paraphrases and near misses, then compare a sentence entailment model with this baseline. I would track false approvals separately because accepting an invented benefit can mislead customers.
