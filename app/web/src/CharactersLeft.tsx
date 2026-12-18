// How many characters a length-limited field has left (G-03; the class
// simulation of December 17), as GOV.UK's character count says it
// (design-system.service.gov.uk components/character-count, read live Dec
// 17): only once the text nears the limit, under the field, in a sentence.
// The field names it as its description (aria-describedby), so a screen
// reader hears it on the field rather than on every key.

/** From how much of the limit the count shows: GOV.UK's example threshold is 75%; 80% leaves the field quieter. */
const FROM = 0.8;

/** Whether the count shows for this much text: from 80% of the limit on. */
export function nearLimit(length: number, limit: number): boolean {
  return length >= Math.ceil(limit * FROM);
}

/** The count under a field, or nothing until the text nears its limit. Give the field `aria-describedby={id}` while it shows. */
export function CharactersLeft({ id, length, limit }: { id: string; length: number; limit: number }) {
  if (!nearLimit(length, limit)) return null;
  const left = Math.max(0, limit - length);
  return (
    <p className="sm-field-hint sm-characters-left" id={id}>
      {`You have ${left} ${left === 1 ? "character" : "characters"} remaining.`}
    </p>
  );
}
