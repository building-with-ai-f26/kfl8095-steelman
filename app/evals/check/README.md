# The evidence check's labeled pairs (M4a-3, K-02)

This folder holds the pairs that a recordable evaluation of the evidence check runs on. They moved here from `eval/` on December 16, 2026, because `eval/` holds only the hard set and its pages.

- `hard-pairs-context.csv` holds the fifteen hard pairs of `eval/hard-pairs.csv` with the same wordings, sources, labels, and kinds, and adds a question and a side to each. Their pages stay in `eval/pages/`.
- `public-pairs.csv` holds 31 pairs that link real, public pages, with a question and a side for each.
- `public-pairs-review.md` gives the reason for each public pair's label, so the builder can confirm the labels quickly.

The agent wrote every wording and labeled every pair, so each row says `designed` in `label_by` until the builder confirms it. The columns, the rules for a recordable run, and the hard set's table are in `eval/README.md`.

The builder runs a recordable evaluation from `app/`, with `OPENROUTER_API_KEY` set. It spends money, and the limit stops it before it passes the amount given.

```sh
npm run ai:slice -- --pairs evals/check/public-pairs.csv --pairs evals/check/hard-pairs-context.csv --pages eval/pages --models anthropic/claude-haiku-5.5 --limit 1
```

The drafts' scripts read only `.json` files from their own folders, so nothing here reaches them. The run's `summary.json` is committed in `evals/results/` under the check's fingerprint.
