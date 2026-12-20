# Grounded or not?

A support policy says pickup is free and delivery costs ₹50. The assistant replies, “Pickup is free of charge and delivery costs ₹80. We offer coupons.”

How much of that answer can a customer rely on? A single yes or no would hide two different problems.

| Claim | Verdict | Evidence |
| --- | --- | --- |
| Pickup is free of charge. | **Supported** | The policy says pickup is free. |
| Delivery costs ₹80. | **Contradicted** | The policy gives a different price, ₹50. |
| We offer coupons. | **Unsupported** | The policy says nothing about coupons. |

This checker takes a reference and an AI answer, splits the answer into claims, and returns a verdict, a reason and any matching excerpts for each one. **Unsupported** means the checker couldn't establish the claim from the supplied text. The store might actually offer coupons.

You can also specify facts the answer must mention. If a receipt is required, for example, the checker can flag that omission separately. It only checks for omissions you explicitly ask about.

## Run it

**Browser.** Open [index.html](index.html) from your local copy of the project. The example runs immediately with **Offline rules**. To try your own passage, replace both texts, clear the sample receipt requirement if it doesn't apply, select a checker and click **Check claims**.

| Offline rules | Semantic (NLI) |
| --- | --- |
| [![Policy check showing the wrong delivery price and missing receipt requirement](docs/rules.png)](docs/rules.png) | [![Semantic check matching a doctor buying a car to a physician purchasing an automobile](docs/semantic.png)](docs/semantic.png) |

**Command line.** From the project directory with Node.js 18 or later, run the rules example without installing anything.

```sh
node checker.js "Pickup is free. Delivery costs ₹50. A receipt is required." \
  "Pickup is free of charge and delivery costs ₹80. We offer coupons." \
  "A receipt is required."
```

For semantic checking, install the dependencies once and add `--nli`.

```sh
npm ci --ignore-scripts
node checker.js --nli "The physician purchased an automobile. A receipt is required." \
  "A doctor bought a car. The physician did not buy a car. The doctor lives in Paris." \
  "A receipt is required."
```

The first two arguments are the reference and answer. Each extra argument is a required fact. Both commands print JSON with `claims` and `missing`. The same functions are available in [checker.js](checker.js) as `check(reference, answer, required)` and `await checkNLI(reference, answer, required)`.

**Downloads.** Both modes process your text locally. Semantic mode needs internet access on first use to download the quantized models from Hugging Face. DeBERTa uses about 233 MiB of weights and MiniLM adds about 22 MiB, plus tokenizer files. Node caches them in `.cache/`. The browser loads Transformers.js from jsDelivr and keeps a separate model cache. If disk space is tight, use just the CLI.

## Approach, baselines, and progression

Each iteration targeted a specific failure mode uncovered by the previous step, while keeping **false approvals** (marking a contradicted or unsupported claim as supported) at zero.

### Evaluation setup

Five fictional passages live in [evaluate.js](evaluate.js) so the checker has to rely on the supplied text instead of memorized facts. Each passage pairs with three single-claim answers — one **supported**, one **contradicted**, and one **unsupported** — for **15 claims** total (10 non-supported claims where a false approval can happen).

I evaluated two settings:
- **Individual passages:** each claim is checked only against its own 2-sentence passage.
- **Combined passages (`--distractors`):** all five passages are concatenated into one document, forcing the checker to ignore unrelated sentences.

### Step 1 — Rule-based baseline

I started with deterministic rules (`check` in [checker.js](checker.js)) so every verdict traces directly to an exact clause:
- Split text on sentences, lines, semicolons, and simple joined clauses with their own subjects.
- Normalize case, articles, contractions, and a small set of equivalent phrases (`free of charge` → `free`, `prohibited` → `not allowed`).
- Compare complete clauses so a qualifier like “free for members” cannot support an unconditional claim like “free.”
- Flag contradictions only on opposite polarity or a single changed numeric value in fixed-value statements (`costs`, `takes`, `lasts`, `is`, `are`, `expires after`).

On [evaluate.js](evaluate.js), the rules scored **8/15** with **0/10** false approvals: **5/5** unsupported, **2/5** contradicted, and **1/5** supported. They missed paraphrases like “We charge nothing for pickup,” swapped subject/object contradictions (“Sol defeated Mira”), and numeric verbs outside the regex (“opened in 1985”). Adding more phrase replacements wouldn't generalize to unfamiliar text.

### Step 2 — Natural language inference (`DeBERTa-v3-small`)

Topic similarity alone cannot separate “Pickup is free” from “Pickup is **not** free.” Both sentences talk about the same thing, so the checker still needs a model that decides agreement vs. contradiction.

I added an optional `--nli` mode using quantized [`Xenova/nli-deberta-v3-small`](https://huggingface.co/Xenova/nli-deberta-v3-small) (~164 MiB plus tokenizer files). It skips synonym normalization, pairs each reference clause (premise) with each claim (hypothesis), and accepts `entailment` or `contradiction` only at confidence ≥ **0.95**.

- **Result:** **12/15** on individual passages (**0/10** false approvals).
- **Failure modes:** missed two paraphrases, treated “some” as contradicting “all,” and approved “Delivery is free” from “Pickup is free” in a separate check.

### Step 3 — Stronger NLI model (`DeBERTa-v3-base-mnli-fever-anli`)

Keeping the same `0.95` threshold and decision logic, I swapped in quantized [`Xenova/DeBERTa-v3-base-mnli-fever-anli`](https://huggingface.co/Xenova/DeBERTa-v3-base-mnli-fever-anli) (~233 MiB plus ~8 MiB of tokenizer files), trained on MNLI, FEVER, and ANLI.

- **Result:** **14/15** on individual passages (**0/10** false approvals).
- **Improvement:** fixed the “Delivery is free” vs. “Pickup is free” false approval and handled the “some” vs. “all” case.
- **Remaining miss:** “No photographs are kept in the Vela archive.”

### Step 4 — Distractor stress test & lexical retrieval (IDF)

Next, I ran all five passages together with `--distractors`. Pairing every claim against every clause dropped accuracy from **14/15** to **7/15** (**0/10** false approvals): unrelated sentences occasionally triggered high-confidence false contradictions that cancelled out genuine supporting evidence.

To filter irrelevant clauses before NLI, I added an **inverse document frequency (IDF)** word-overlap ranker:
- Ignore common English stopwords only while ranking — NLI still reads the original wording, including negation.
- Pass up to **3** clauses scoring at least **50%** of the best positive overlap score (or return `unsupported` if there is no overlap).
- Send tiny references (1 clause, or up to 3 clauses with at most one content word each) straight to NLI.

- **Result:** restored `--distractors` from **7/15** back to **14/15** (**0/10** false approvals).
- **Failure mode:** lexical overlap cannot retrieve paraphrases that share no content words (e.g., matching “A doctor bought a car” to “The physician purchased an automobile”).

### Step 5 — Dense retrieval (`all-MiniLM-L6-v2`)

To close the zero-overlap gap, I replaced the IDF ranker with quantized [`Xenova/all-MiniLM-L6-v2`](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (~22 MiB plus tokenizer files). Reference clauses are deduplicated, embedded once per check in batches of 16, and mean-pooled/normalized so dot products equal cosine similarity.

- **Result:** **14/15** on both individual and combined passages (**0/10** false approvals), tying IDF on the development set while retrieving “The physician purchased an automobile” for “A doctor bought a car” (verified by the `TEST_MODELS=1` test).

### Baseline comparison

| Stage | Individual | Combined (`--distractors`) | False approvals | Key takeaway |
| --- | ---: | ---: | ---: | --- |
| Rules baseline (`check`) | 8/15 | — | 0/10 | Traceable and safe, misses paraphrases and structural conflicts |
| `DeBERTa-v3-small`, all pairs | 12/15 | — | 0/10 | Handles simple paraphrases; false approval on “Delivery” vs. “Pickup” |
| `DeBERTa-v3-base`, all pairs | 14/15 | 7/15 | 0/10 | Stronger reasoning, but unrelated clauses trigger false conflicts |
| `DeBERTa-v3-base` + IDF retrieval | — | 14/15 | 0/10 | Recovers from distractors; misses zero-overlap paraphrases |
| `DeBERTa-v3-base` + `MiniLM` (current) | **14/15** | **14/15** | **0/10** | Matches IDF on dev set and retrieves zero-overlap paraphrases |

`—` indicates a setting not recorded separately at that intermediate commit. The development set contains 15 reused examples; it is useful for catching regressions between steps, not for estimating real-world error rates on unseen documents.

## How semantic mode works

![Excalidraw diagram showing MiniLM selecting clauses for DeBERTa, the three verdicts and the optional check for missing facts](docs/design.svg)

[Editable Excalidraw source](docs/design.excalidraw) · [Full-size diagram](docs/design.svg)

1. **Find evidence.** MiniLM encodes distinct reference clauses once per check, in batches of 16. For each claim, keep up to three clauses whose cosine similarity reaches both `0.35` and `75%` of the best match. A single reference clause goes straight to DeBERTa.
2. **Decide the verdict.** Count entailment or contradiction only when it wins with a score of at least `0.95`. If both have qualifying evidence, return `unsupported` with both excerpts for review. If neither qualifies, or retrieval finds nothing, return `unsupported`.
3. **Check omissions.** For each required fact, ask whether a supported answer claim implies it (premise = claim, hypothesis = required fact). If none does, add it to `missing`.

## Reproduce the checks

```sh
node --test                            # Offline tests
TEST_MODELS=1 node --test              # Include the real-model paraphrase test
node evaluate.js                       # Rules baseline (8/15)
node evaluate.js --nli                 # MiniLM + DeBERTa, one passage at a time (14/15)
node evaluate.js --nli --distractors   # MiniLM + DeBERTa, all five passages together (14/15)
```

The evaluation commands print mistakes so you can compare versions. The test suite fails on regressions. Intermediate snapshots (`DeBERTa-v3-small`, all-pairs `DeBERTa-v3-base`, and IDF retrieval) are recorded in the git history (`aa625c1`, `f203b17`, `86b01a6`).

## Where it still gets things wrong

The semantic checker missed “No photographs are kept in the Vela archive” even though the reference says the archive doesn't store photographs. It also treated a museum closing on Tuesdays as contradicting a Monday closure. Both could be true.

The cutoffs are heuristics. A high model score can still be wrong, the top three results can leave out important context, and a single premise–claim pair over 512 tokens raises an error. One fact per sentence works best.

With more time, I'd test unseen passages where several sentences discuss the same person or place but give different dates or conditions. I'd check which evidence was retrieved before changing any thresholds. That would tell me whether the checker missed the right sentence or misread it.
