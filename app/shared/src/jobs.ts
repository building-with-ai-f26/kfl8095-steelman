// The steps of each kind of AI job, in order (M4c-4, K-02). The runner names
// the step a job is on with one of these keys, and the web app turns each key
// into the words a person reads (M4c-5), so the two agree on the same list.

export const JOB_STEPS = {
  test: ["first", "second", "third"],
  // The evidence check (M4e-5): read the sources, ask the model about each, save the result.
  check: ["read", "judge", "save"],
  // A row's wording draft (M4f-1): read the row's wordings, read the sources the first one cites, write a clearer one.
  wording_draft: ["read", "sources", "write"],
  // A side's argument draft (M4g-1): search the web, open what it found, write the argument, check each citation.
  argument_draft: ["search", "open", "write", "check"],
} as const satisfies Record<string, readonly string[]>;

/** The key of one step of one kind of job. */
export type JobStep = (typeof JOB_STEPS)[keyof typeof JOB_STEPS][number];
