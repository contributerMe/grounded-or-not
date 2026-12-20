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

## How the checker evolved

### Starting with a baseline

I started with rules because I wanted to be able to trace each verdict back to a line of text. The checker splits sentences and some joined clauses, normalizes wording and compares complete clauses. It catches changes like “allowed” to “not allowed” and simple price changes. Comparing the whole clause also helps keep “free for members” from turning into a promise of free service for everyone.

Then I tried “We charge nothing for pickup.” The rules missed it. I could have added another phrase replacement, but that wouldn't help much on an unfamiliar article.

To measure the gap, I put five fictional passages in [evaluate.js](evaluate.js). Each has three claims, one supported, one contradicted and one with too little evidence. The rules got **8 of 15** right. They correctly rejected all five claims with insufficient evidence, but recognized only one of the five supported claims.

### Why natural language inference?

“Pickup is free” and “Pickup is **not** free” are about the same thing. A similarity search should bring those sentences together. The checker still needs to decide whether they agree.

That's where natural language inference (NLI) comes in. [DeBERTa](https://huggingface.co/Xenova/DeBERTa-v3-base-mnli-fever-anli) reads a reference clause and an answer claim together and scores three possible relationships — entailment, contradiction and neutral. The first small model got 12/15. Switching to the base model trained on MNLI, FEVER and ANLI brought that to 14/15.

### Why add embeddings?

I combined the five passages into one document and ran the same claims again. Comparing every claim against every clause dropped the score to **7/15**. An unrelated sentence could produce a confident contradiction and cancel out good evidence.

Ranking clauses by shared words brought the score back to 14/15. But how do you find “The physician purchased an automobile” when the claim is “A doctor bought a car”? The two sentences share no content words.

[MiniLM](https://huggingface.co/Xenova/all-MiniLM-L6-v2) found that paraphrase in a separate test. It tied the word-based ranker on the original examples. The reason to keep it was the ability to find evidence across different wording.

## How semantic mode works

![Excalidraw diagram showing MiniLM selecting clauses for DeBERTa, the three verdicts and the optional check for missing facts](docs/design.svg)

[Editable Excalidraw source](docs/design.excalidraw) · [Full-size diagram](docs/design.svg)

1. **Find evidence.** MiniLM encodes distinct reference clauses once per check, in batches of 16. For each claim, keep up to three clauses whose cosine similarity reaches both 0.35 and 75% of the best match. A single reference clause goes straight to DeBERTa.
2. **Decide the verdict.** Count entailment or contradiction only when it wins with a score of at least 0.95. If both have qualifying evidence, return unsupported with both excerpts for review. If neither qualifies, or retrieval finds nothing, return unsupported.
3. **Check omissions.** For each required fact, ask whether a supported answer claim implies it. If none does, add it to `missing`.

## Reproduce the checks

```sh
node --test                            # Offline tests
TEST_MODELS=1 node --test              # Include the real-model paraphrase test
node evaluate.js                       # Rules baseline
node evaluate.js --nli                 # One passage at a time
node evaluate.js --nli --distractors   # All five passages together
```

The evaluation commands print mistakes so you can compare versions. The test suite fails on regressions.

| Current checker | Correct verdicts | False approvals |
| --- | ---: | ---: |
| Rules, individual passages | 8/15 | 0/10 |
| MiniLM + DeBERTa, individual passages | 14/15 | 0/10 |
| MiniLM + DeBERTa, combined passages | 14/15 | 0/10 |

A false approval means the checker marked a contradicted or unsupported claim as supported. These are 15 development examples reused while building the checker. They tell us little about how often it will make mistakes on a new Wikipedia article.

## Where it still gets things wrong

The semantic checker missed “No photographs are kept in the Vela archive” even though the reference says the archive doesn't store photographs. It also treated a museum closing on Tuesdays as contradicting a Monday closure. Both could be true.

The cutoffs are heuristics. A high model score can still be wrong, the top three results can leave out important context, and a single premise–claim pair over 512 tokens raises an error. One fact per sentence works best.

With more time, I'd test unseen passages where several sentences discuss the same person or place but give different dates or conditions. I'd check which evidence was retrieved before changing any thresholds. That would tell me whether the checker missed the right sentence or misread it.
