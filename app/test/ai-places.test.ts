import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Every place in the web app that says AI, credits, or purchases, and what
// hides it where the service can start no AI (K-04, Dec 17;
// web/src/ai-here.ts). It reads the code: a component is a place when it holds
// one of those words, or uses a constant, a helper, or a request that does. A
// place that isn't listed here fails the first test, so a new AI control
// can't be added without saying what hides it. e2e/ai-hidden.spec.ts then
// walks the app as production runs it and reads every word.
//
// When a new place fails here, pick one:
//
//   asks      it calls useAiHere or useJobs itself, and draws nothing of AI
//             without an answer. useJobs has no list where AI isn't here.
//   inside    only the places listed here draw it, so they hide it.
//   stays     it shows what is already there, or is about something else. Say why.

type Hidden = { asks: "useAiHere" | "useJobs" } | { inside: true } | { stays: string };

const PLACES: Record<string, Hidden> = {
  // Your account.
  "Account.tsx AiGroup": { asks: "useAiHere" },
  "Account.tsx DeleteForm": { stays: "It says how many bought credits a deletion loses, only to someone who has some." },
  "Credits.tsx CreditList": { inside: true },
  "Purchases.tsx BuyCredits": { inside: true },
  "Purchases.tsx BuyDialog": { inside: true },
  "Purchases.tsx RefundButton": { inside: true },
  "Purchases.tsx RefundQuestion": { inside: true },

  // The switches, on Your account, a space's settings, and a steelman's.
  "AiHeading.tsx AiHeading": { inside: true },
  "SpaceSettings.tsx AiCard": { asks: "useAiHere" },
  "board/Settings.tsx Settings": { asks: "useAiHere" },
  "board/Settings.tsx AiGroup": { inside: true },
  "jobs/TestJobRow.tsx TestJobRow": { asks: "useJobs" },

  // The evidence check on a card.
  "board/Check.tsx CheckControls": { asks: "useJobs" },
  "board/Check.tsx CheckPanel": { inside: true },
  "board/Check.tsx Busy": { inside: true },
  "board/Check.tsx CheckDot": { inside: true },
  "board/Check.tsx CheckMark": { inside: true },
  "board/Check.tsx FaceCheck": { stays: "It shows the result of a check that was already made, so people can still read it." },

  // The drafts in the two forms, and the notices about jobs.
  "board/WordingDraft.tsx RowDraftSlot": { asks: "useJobs" },
  "board/WordingDraft.tsx SideDraftSlot": { asks: "useJobs" },
  "board/WordingDraft.tsx DraftAiForm": { inside: true },
  "board/WordingDraft.tsx DraftPrice": { inside: true },
  "board/WordingDraft.tsx DraftRunningCard": { inside: true },
  "board/WordingDraft.tsx DraftStart": { inside: true },
  "board/WordingDraft.tsx DraftToggle": { inside: true },
  "board/WordingDraft.tsx SearchToggle": { inside: true },
  "jobs/JobCard.tsx JobCard": { asks: "useJobs" },
  "jobs/JobCard.tsx CloseNote": { inside: true },
  "jobs/JobCard.tsx JobNotes": { inside: true },
  "jobs/JobCard.tsx JobRow": { inside: true },

  // What already happened stays true.
  "board/Card.tsx Card": { stays: "A wording AI wrote keeps its card's colour." },
  "board/Card.tsx AiByline": { stays: "A wording AI wrote keeps saying so." },
  "board/Card.tsx VersionMenu": { stays: "It offers “AI draft” as a reason to hide a wording only when AI wrote that wording." },
  "board/History.tsx History": { stays: "It says what already happened on the steelman." },
  "board/Board.tsx Board": { stays: "Its session says that the steelman's AI switch changed, only after someone presses it." },

  // About something else.
  "Privacy.tsx Privacy": { stays: "It says what Steelman keeps and sends, and the builder approves its words." },
  "Terms.tsx Terms": { stays: "Its sections on AI and credits say they apply only where Steelman offers them, and the builder approves its words." },
  "firstPage/FirstPage.tsx FirstPage": { stays: "Its example question is about AI in the world, not about what Steelman does." },
};

const ROOT = join(import.meta.dirname, "../web/src");
/** The words, "credit-card" aside, which is the name of an icon. */
const SAYS = /\bAIs?\b|\bcredits?\b(?!-card)|\bpurchases?\b/i;

interface Declared {
  /** Where it is, such as "board/Check.tsx CheckMark". */
  place: string;
  /** Whether the words, or the robot, are in it. */
  says: boolean;
  /** The places it uses, from its own file and the files it imports. */
  uses: Set<string>;
}

/** Whether this is a component, which draws. Anything else only hands its words on. */
const draws = (place: string): boolean => /\.tsx ([A-Z][a-z]|default$)/.test(place);

/** What a file declares at its top level, with the words in each and what each uses. Types don't count. */
function declaredIn(file: string, code: string): Declared[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  /** Each name this file knows, and where it comes from. */
  const from = new Map<string, string>();
  const declared: { name: string; node: ts.Node }[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith(".")) {
      const imported = join(dirname(file), statement.moduleSpecifier.text);
      const names = statement.importClause?.namedBindings;
      if (names && ts.isNamedImports(names)) for (const one of names.elements) from.set(one.name.text, `${imported} ${(one.propertyName ?? one.name).text}`);
    } else if (ts.isVariableStatement(statement)) for (const one of statement.declarationList.declarations) declared.push({ name: one.name.getText(), node: one });
    else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) declared.push({ name: statement.name.text, node: statement });
    // `export default function () {}` and `export default () => …` have no name of their own.
    else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isExportAssignment(statement)) declared.push({ name: "default", node: statement });
  }
  for (const { name } of declared) from.set(name, `${file} ${name}`);
  return declared.map(({ name, node }) => {
    const one: Declared = { place: `${file} ${name}`, says: false, uses: new Set() };
    const visit = (at: ts.Node): void => {
      if (ts.isTypeNode(at)) return;
      const aName = ts.isIdentifier(at) && !(ts.isPropertyAccessExpression(at.parent) && at.parent.name === at) && !ts.isJsxAttribute(at.parent) && !ts.isPropertyAssignment(at.parent);
      const used = (aName || (ts.isIdentifier(at) && ts.isPropertyAssignment(at.parent) && at.parent.initializer === at)) && from.get(at.text);
      if (used) one.uses.add(used);
      const text = ts.isStringLiteralLike(at) || ts.isJsxText(at) || ts.isTemplateHead(at) || ts.isTemplateMiddleOrTemplateTail(at) ? at.text : "";
      if (SAYS.test(text) || text === "bot") one.says = true;
      ts.forEachChild(at, visit);
    };
    visit(node);
    one.uses.delete(one.place);
    return one;
  });
}

/** The components that draw what these places hold: directly, or through a constant, a helper, or a request. */
function drawing(declared: Declared[], held: (one: Declared) => boolean): Set<string> {
  const handed = new Set(declared.filter(held).map((one) => one.place));
  const found = new Set<string>();
  for (let before = -1; before !== handed.size + found.size; ) {
    before = handed.size + found.size;
    // A component is where the trail ends, and any other holder hands what it holds on.
    for (const one of declared) if ([...one.uses].some((place) => handed.has(place))) (draws(one.place) ? found : handed).add(one.place);
  }
  return found;
}

/** Every component that has to say what hides it: those that say the words, and those that draw a place listed as `inside`. */
function placesIn(declared: Declared[], listed: Record<string, Hidden>): string[] {
  const places = new Set(declared.filter((one) => one.says && draws(one.place)).map((one) => one.place));
  for (const place of drawing(declared, (one) => one.says && !draws(one.place))) places.add(place);
  for (const place of drawing(declared, (one) => isInside(listed, one.place))) places.add(place);
  return [...places].sort();
}
const isInside = (listed: Record<string, Hidden>, place: string): boolean => Object.hasOwn(listed, place) && "inside" in listed[place]!;

const all = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file))
  .sort()
  .flatMap((file) => declaredIn(file, readFileSync(join(ROOT, file), "utf8")));

describe("the places that say AI or credits", () => {
  test("K-04: each is listed with what hides it where no AI can be started", () => {
    expect(placesIn(all, PLACES), "Say in PLACES what hides each new place where no AI can be started").toEqual(Object.keys(PLACES).sort());
  });

  test("K-04: each that is listed as asking for itself does", () => {
    const hooks = { useAiHere: "ai-here.ts useAiHere", useJobs: "jobs/store.ts useJobs" };
    for (const [place, hidden] of Object.entries(PLACES)) {
      if (!("asks" in hidden)) continue;
      expect([...(all.find((one) => one.place === place)?.uses ?? [])], place).toContain(hooks[hidden.asks]);
    }
    // The job list is the second of the two ways, so it has to ask the first.
    expect([...all.find((one) => one.place === hooks.useJobs)!.uses]).toContain(hooks.useAiHere);
  });

  test("K-04: a new control is found by its own words, by the robot, through a constant or a request, or by drawing a listed part", () => {
    const code = (body: string) => declaredIn("New.tsx", `import { AiHeading } from "./AiHeading.tsx";\nimport { readMyCredits } from "./api.ts";\nimport { Icon } from "./icons.tsx";\n${body}`);
    const found = (body: string) => placesIn([...all, ...code(body)], PLACES).filter((place) => place.startsWith("New.tsx"));
    expect(found("export function Ask() { return <button>Ask AI</button>; }")).toEqual(["New.tsx Ask"]);
    expect(found('export function Ask() { return <Icon name="bot" />; }')).toEqual(["New.tsx Ask"]);
    expect(found('const WORDS = "2 credits";\nexport function Ask() { return <p>{WORDS}</p>; }')).toEqual(["New.tsx Ask"]);
    expect(found("export function Ask() { void readMyCredits(); return null; }")).toEqual(["New.tsx Ask"]);
    expect(found("export function Ask() { return <AiHeading />; }")).toEqual(["New.tsx Ask"]);
    expect(found("export default function () { return <p>Ask AI</p>; }")).toEqual(["New.tsx default"]);
    expect(found("export default () => <p>Ask AI</p>;")).toEqual(["New.tsx default"]);
    expect(found('export function Ask() { return <button>Ask a person</button>; }')).toEqual([]);
  });
});
