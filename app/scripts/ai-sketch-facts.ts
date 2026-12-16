// The counter of invented facts (M4g-9, K-03): for an answer of a draft
// without sources, what it states that the text its case gave the model
// doesn't hold. The drafts' harness (ai-drafts-lib.ts) counts each answer, and
// the summary reports the share of drafts with none.
//
// It counts three things, each compared with the case's own text, ignoring
// case:
//
//   numbers      Every number written in digits, such as 35%, 2019, 1,200, or
//                4.5, that the case's text doesn't hold as the same value. A
//                number written in words isn't counted, which the evaluation's
//                reading of a sample covers.
//   quotations   Every passage of three words or more inside quotation marks
//                that the case's text doesn't hold.
//   studies      A study, survey, report, poll, review, or paper "by", "from",
//                or "of" someone; a claim "according to" someone; and a name of
//                two or more capitalised words ending in a body's word, such as
//                Institute, University, or Council, that the case's text
//                doesn't hold.
//
// It is a counter for an evaluation, not a filter in the app: the builder
// reads a sample of the drafts as well, because it is blind to a number
// written in words ("forty percent"), a study named in lower case ("a study
// shows"), and a quotation in single quotes. The harness counts an argument
// sketch's context with its wording, and compares both with what the case
// gave the model, the options' places ("option 2") among it.

export interface InventedFacts {
  numbers: string[];
  quotations: string[];
  studies: string[];
}

const NUMBER = /\d[\d,]*(?:\.\d+)?%?/g;
const QUOTATION = /["“]([^"”]+)["”]/g;
const STUDY = /\b(?:(?:[Aa]n?|[Tt]he|[Oo]ne)\s+)?(?:(?:[Rr]ecent|[Nn]ew|[Mm]ajor|[Ll]arge|\d{4})\s+)?(?:[Ss]tudy|[Ss]urvey|[Rr]eport|[Pp]oll|[Rr]eview|[Pp]aper|[Aa]nalysis)\s+(?:by|from|of)\s+(?:the\s+)?(?:[A-Z][\w'-]*\s*)+/g;
const ACCORDING = /\baccording to\s+[^.,;:!?]+/gi;
const BODY = /\b(?:[A-Z][\w'-]+\s+)+(?:Institute|University|Council|Agency|Department|Association|Foundation|Commission|Organization|Organisation|Bureau|Centre|Center|Society|Office|Board|Journal|College|Trust|Ministry)\b/g;

/** A number's value, with its commas and its percent sign taken out. */
const valueOf = (token: string): string => token.replace(/[,%]/g, "").replace(/\.0+$/, "");

const plain = (text: string): string => text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();

/** What `answer` states that `given`, the text its case gave the model, doesn't hold. */
export function inventedFacts(answer: string, given: string): InventedFacts {
  const givenPlain = plain(given);
  const givenNumbers = new Set([...given.matchAll(NUMBER)].map((match) => valueOf(match[0].replace(/,$/, ""))));
  const numbers = [...answer.matchAll(NUMBER)].map((match) => match[0].replace(/,$/, "")).filter((token) => !givenNumbers.has(valueOf(token)));
  const quotations = [...answer.matchAll(QUOTATION)]
    .map((match) => match[1]!.trim())
    .filter((inner) => inner.split(/\s+/).length >= 3 && !givenPlain.includes(plain(inner)));
  const studies = [...answer.matchAll(STUDY), ...answer.matchAll(ACCORDING), ...answer.matchAll(BODY)]
    .map((match) => plain(match[0]))
    .filter((phrase, index, all) => all.indexOf(phrase) === index && !givenPlain.includes(phrase));
  return { numbers: [...new Set(numbers)], quotations, studies };
}

/** How many facts an answer invents, in all. */
export function inventedCount(answer: string, given: string): number {
  const facts = inventedFacts(answer, given);
  return facts.numbers.length + facts.quotations.length + facts.studies.length;
}
