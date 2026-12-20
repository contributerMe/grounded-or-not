# Grounded or not?

Check a support answer against a short English policy. Each claim gets a verdict, a reason and any matching evidence. Both modes run locally without API keys. The default rules need no dependencies.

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

## Semantic mode (NLI)

In the browser, select **Semantic (NLI)** and click **Check claims**. For the CLI, install the locked dependencies once and use the flag below.

```sh
npm ci --ignore-scripts
node checker.js --nli "Pickup is free." "We charge nothing for pickup. Pickup is not free."
node evaluate.js --nli
node evaluate.js --nli --distractors
TEST_MODELS=1 node --test
```

The first run downloads [8-bit DeBERTa-v3-base-mnli-fever-anli](https://huggingface.co/Xenova/DeBERTa-v3-base-mnli-fever-anli) (about 233 MiB plus 8 MiB of tokenizer files). For multiple distinct reference clauses, the checker also downloads [8-bit MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (about 22 MiB of weights). Node caches both models in `.cache/`. The browser loads Transformers.js from jsDelivr and downloads its own copies of the models from Hugging Face. Your text stays on the device. Use just the CLI to avoid a second model download.

`await checkNLI(reference, answer, required)` uses the same clause splitter as the rules and skips synonym normalization. MiniLM encodes unique reference clauses in batches of 16 and reuses their vectors across claims in the same check. It can retrieve “The physician purchased an automobile” for “A doctor bought a car” even when the two share no content words. The optional `TEST_MODELS=1` test checks this with the real models.

Each claim gets up to three clauses ranked by cosine similarity. Candidates must reach both 0.35 and 75% of the best similarity. These are heuristics. If none qualify, the claim is unsupported. A single reference clause goes directly to DeBERTa.

DeBERTa compares each selected clause (premise) with the claim (hypothesis). The checker keeps the strongest entailment and contradiction scoring at least 0.95. Either alone yields supported or contradicted respectively. Both together or neither yields unsupported. A required fact counts as covered when a supported claim entails it at the same cutoff.

The cutoff is a heuristic chosen while testing. Model scores can be misleading. For example, the model called “The museum is closed on Tuesdays” a contradiction of “The museum is closed on Mondays,” even though both could be true. Unrelated sentences can also cause false contradictions. Retrieval can miss low-similarity paraphrases or conflicting evidence outside the top three. A pair over 512 tokens raises an error.

## How the offline rules work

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

With the same 0.95 cutoff, DeBERTa-v3-base-mnli-fever-anli scored 14/15 on the development set, up from 12/15 for DeBERTa-v3-small. Both had zero false approvals out of ten. The new model missed the paraphrase “No photographs are kept in the Vela archive.” In a separate check, it correctly marked “Delivery is free” as unsupported given “Pickup is free.” With `--distractors`, each claim is checked against all five passages together. Comparing every clause scored 7/15. Both the previous word-based retrieval and MiniLM scored 14/15 with no false approvals on this set. I would next test passages where several sentences discuss the same subject but disagree on dates or conditions.
