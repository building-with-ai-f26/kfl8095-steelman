// The questions that roll past on the first page (M6-5, L-10), each with the kind of group that might take it up.
// They were written for this page, and name no real group. Each one has two fair sides, and none is about a party or a
// candidate. Light ones sit between heavy ones, so that any few in a row show the range.

export interface Example {
  who: string;
  question: string;
}

export const EXAMPLES: readonly Example[] = [
  { who: "Classroom", question: "Should homework be graded?" },
  { who: "City council", question: "Should Main Street close to cars on weekends?" },
  { who: "Roommates", question: "Should we get a dog?" },
  { who: "Law firm", question: "Should we settle or go to trial?" },
  { who: "Product team", question: "Should we launch now or keep testing?" },
  { who: "Family", question: "Should we move closer to the grandparents?" },
  { who: "Newsroom", question: "Should we run a story with an unnamed source?" },
  { who: "Restaurant", question: "Should higher prices replace tips?" },
  { who: "Nonprofit board", question: "Should we spend our savings to help more people now?" },
  { who: "Book club", question: "Was the narrator lying to us?" },
  { who: "Business", question: "Should everyone come back to the office?" },
  { who: "Hospital", question: "Should visitors be welcome at any hour?" },
  { who: "Research lab", question: "Should we share our data before we publish?" },
  { who: "Apartment building", question: "Should we allow short-term rentals?" },
];

/** How many times the list is drawn, one after another, so that there's always a question above and below. */
export const COPIES = 3;

/** The same question's row in the middle copy, where the next turn starts. The move there can't be seen. */
export const home = (row: number, count: number) => count + (row % count);
