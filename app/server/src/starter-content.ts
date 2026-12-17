// What the starter steelman says (M-09, Dec 17): "Does a hot dog count as a
// sandwich?", the question the builder chose, with Yes and No. Everyone's
// account starts with a copy (starter-board.ts).
//
// Eleven shared example people are on it: six wrote it and voted on its
// arguments, and all of them voted on a side (B-10). Each is named after what
// goes on a hot dog, with "example." first, which no one can pick as a
// username (USERNAME in shared/src/inputs.ts takes no dots), so their names
// say what they are wherever the app shows them.
//
// Every quote below is on the page its source links to, read on Dec 17, 2026.
// Two sources support the wordings that cite them. The Hot Dog Council's only
// partly does: it names the hot dog "formerly known as a sandwich".

import { EXAMPLE_PREFIX } from "@steelman/shared";

const TOPPINGS = ["cheese", "chili", "ketchup", "kraut", "mayo", "mustard", "onion", "pickle", "relish", "slaw", "tomato"] as const;
export type Topping = (typeof TOPPINGS)[number];

/** An example person's ID, which is also their username, as the stand-ins' are (account.ts). */
export const examplePerson = (topping: Topping): string => `${EXAMPLE_PREFIX}${topping}`;
export const STARTER_PEOPLE: readonly string[] = TOPPINGS.map(examplePerson);

export interface StarterSource {
  name: string;
  locator: string;
  finding: string;
}

const DICTIONARY: StarterSource = {
  name: "Sandwich History: 10 Words You Can Chew On (Merriam-Webster)",
  locator: "https://www.merriam-webster.com/wordplay/to-chew-on-10-kinds-of-sandwiches",
  finding: "Merriam-Webster defines a sandwich as “two or more slices of bread or a split roll having a filling in between,” and says that a hot dog is one.",
};
const TAX_BULLETIN: StarterSource = {
  name: "Tax Bulletin ST-835: Sandwiches (New York State)",
  locator: "https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/sandwiches.htm",
  finding: "The examples of taxable sandwiches include “hot dogs and sausages on buns, rolls, etc.”",
};
const COUNCIL: StarterSource = {
  name: "Is a Hot Dog a Sandwich? (National Hot Dog and Sausage Council)",
  locator: "https://hot-dog.org/culture/hot-dog-sandwich",
  finding: "The council says that a hot dog is more than “just a sandwich,” and calls it a “hot dog formerly known as a sandwich.”",
};

export interface StarterWording {
  by: Topping;
  text: string;
  /** Who voted that it states the argument best (up), or that it doesn't (down). Only an argument with more than one wording has these. */
  best?: { up: Topping[]; down?: Topping[] };
  evidence?: { source: StarterSource; yes: Topping[]; no: Topping[] };
  comments?: { by: Topping; body: string }[];
}

export interface StarterArgument {
  important: { up: Topping[]; down?: Topping[] };
  /** In the order they were added: the first one began the argument. */
  wordings: [StarterWording, ...StarterWording[]];
}

export interface StarterOption {
  name: string;
  /** Who agrees with the side's whole case, each person with one side at most, and their answer to whether its strongest arguments are there (B-10). At least five a side, so its hexagon shows its colour. */
  agree: { by: Topping; strongest: boolean }[];
  arguments: StarterArgument[];
}

export const STARTER: { question: string; options: StarterOption[] } = {
  question: "Does a hot dog count as a sandwich?",
  options: [
    {
      name: "Yes",
      agree: [
        { by: "ketchup", strongest: true },
        { by: "onion", strongest: true },
        { by: "relish", strongest: true },
        { by: "cheese", strongest: true },
        { by: "chili", strongest: true },
        { by: "slaw", strongest: false },
      ],
      arguments: [
        {
          important: { up: ["ketchup", "onion", "relish", "pickle", "mustard"] },
          wordings: [
            { by: "ketchup", text: "It’s meat in bread. That’s a sandwich.", best: { up: ["ketchup", "kraut"] } },
            {
              by: "onion",
              text: "The dictionary says that a hot dog is a sandwich.",
              best: { up: ["onion"], down: ["pickle"] },
              evidence: { source: DICTIONARY, yes: ["onion", "ketchup", "relish"], no: [] },
            },
            {
              by: "relish",
              text: "A sandwich is a filling between slices of bread or inside a split roll. A hot dog is a sausage inside a split roll.",
              best: { up: ["relish", "mustard", "onion", "pickle"] },
              evidence: { source: DICTIONARY, yes: ["relish", "ketchup", "onion", "mustard", "pickle"], no: ["kraut"] },
            },
          ],
        },
        {
          important: { up: ["onion", "ketchup", "relish"] },
          wordings: [{ by: "onion", text: "A meatball sub is a sandwich. A hot dog is the same thing with one long meatball." }],
        },
        {
          important: { up: ["relish", "ketchup"], down: ["mustard"] },
          wordings: [
            {
              by: "relish",
              text: "New York State lists hot dogs on buns as sandwiches for sales tax, and the tax office isn’t known for its jokes.",
              evidence: { source: TAX_BULLETIN, yes: ["relish", "ketchup", "onion", "mustard", "pickle", "kraut"], no: [] },
              comments: [{ by: "pickle", body: "The same list has burritos on it, so New York isn’t very picky." }],
            },
          ],
        },
        {
          important: { up: ["ketchup"], down: ["kraut", "pickle"] },
          wordings: [{ by: "ketchup", text: "You hold it in one hand, the filling falls out of the other end, and you need a napkin. It’s a sandwich." }],
        },
      ],
    },
    {
      name: "No",
      agree: [
        { by: "kraut", strongest: true },
        { by: "mustard", strongest: true },
        { by: "pickle", strongest: false },
        { by: "mayo", strongest: true },
        { by: "tomato", strongest: false },
      ],
      arguments: [
        {
          important: { up: ["mustard", "kraut", "pickle", "onion", "relish", "ketchup"] },
          wordings: [
            { by: "kraut", text: "In everyday speech, people don’t use the word “sandwich” for a hot dog.", best: { up: ["kraut"], down: ["onion"] } },
            {
              by: "mustard",
              text: "If you asked for a sandwich and someone handed you a hot dog, you’d think they misheard you.",
              best: { up: ["mustard", "pickle", "relish", "ketchup"] },
            },
          ],
        },
        {
          important: { up: ["pickle", "mustard", "kraut", "relish"] },
          wordings: [{ by: "pickle", text: "If a hot dog counts, so does a taco, and soon the word “sandwich” just means “lunch.”" }],
        },
        {
          important: { up: ["kraut", "mustard"] },
          wordings: [{ by: "kraut", text: "A sandwich has a top and a bottom. A hot dog only has a left and a right." }],
        },
        {
          important: { up: ["mustard", "pickle"], down: ["onion"] },
          wordings: [
            {
              by: "mustard",
              text: "The National Hot Dog and Sausage Council says that a hot dog isn’t a sandwich, and nobody has thought about it more.",
              evidence: { source: COUNCIL, yes: ["mustard", "pickle"], no: ["onion", "relish", "ketchup"] },
              comments: [{ by: "onion", body: "The page calls it a “hot dog formerly known as a sandwich,” so it used to be one. The source only partly supports this wording." }],
            },
          ],
        },
      ],
    },
  ],
};
