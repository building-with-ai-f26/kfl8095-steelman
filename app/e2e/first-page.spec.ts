// The first page (M6-2 and M6-3, L-10): what someone sees at the address before they sign in. It tells its story by
// scrolling, with the browser's own scrolling, so these tests scroll and look at what's drawn. Against the real
// service with sign-in turned on (support/sign-in.ts).

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { TEST_POSTHOG } from "./support/board.ts";
import { expect, signInByCode, test } from "./support/sign-in.ts";

/** Where the story's moments are, in screens scrolled (web/src/firstPage/story.ts). */
const TOGETHER = 2.1;
const RANKED = 5.35;
const WORDED = 7.4;
const SUPPORTED = 9.7;
const RESULT = 10.75;
/** On a phone, after the switch has moved to the other side. */
const OTHER_SIDE = 11.6;

/** The first page's own download. */
const FIRST_PAGE_FILE = /\/FirstPage-[^/]+\.js$/;

const stage = (page: Page) => page.locator(".fp-track");

/** Scrolls as a reader does, then waits for the picture to catch up with the page. */
async function scrollTo(page: Page, screens: number): Promise<void> {
  await page.evaluate((p) => window.scrollTo(0, p * window.innerHeight), screens);
  await expect.poll(async () => Number(await stage(page).getAttribute("data-shown"))).toBeCloseTo(screens, 2);
}

/** The cards that can be read now, from the top of the screen to the bottom, or from left to right. */
async function cards(page: Page, along: "y" | "x" = "y", within = ""): Promise<string[]> {
  return page.evaluate(
    ([axis, scope]) =>
      [...document.querySelectorAll<HTMLElement>(`.fp-track ${scope} .card`)]
        .filter((card) => getComputedStyle(card).visibility === "visible" && Number(getComputedStyle(card).opacity) > 0.9)
        .map((card) => ({ at: card.getBoundingClientRect()[axis], text: card.querySelector(".face")!.textContent! }))
        .sort((a, b) => a.at - b.at)
        .map((card) => card.text),
    [along, within] as const,
  );
}

/** The sentence under the picture. */
async function caption(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".fp-track .say p")].filter((line) => getComputedStyle(line).visibility === "visible" && Number(getComputedStyle(line).opacity) > 0.9).map((line) => line.textContent!));
}

/** Analytics running, and nothing sent anywhere. */
const quietPostHog = (page: Page) => page.context().route(`${TEST_POSTHOG.host}/**`, (route) => route.fulfill({ contentType: "text/javascript", body: "" }));

async function opened(page: Page): Promise<void> {
  await page.goto("/");
  await expect(stage(page)).toHaveAttribute("data-shown", /\d/);
}

test("M6-2, L-10: a signed-out visitor to the address sees the first page, and both Sign ins lead to the card", async ({ site }) => {
  const page = await site.browse();
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await opened(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Steelman");
  await expect(page.getByText("Build the strongest case for every side, together.")).toBeAttached();
  await expect(page.getByLabel("Email")).toHaveCount(0);
  // It reads nothing but who is asking and the site's settings. (The test accounts are the tests' own.)
  expect(asked.filter((path) => FIRST_PAGE_FILE.test(path)).length).toBeGreaterThan(0);
  expect([...new Set(asked.filter((path) => path.startsWith("/api/") && path !== "/api/test-users"))].sort()).toEqual(["/api/auth/get-session", "/api/config"]);

  await page.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");

  await page.goBack();
  await expect(stage(page)).toHaveAttribute("data-shown", /\d/);
  await page.getByRole("main").getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByLabel("Email")).toBeFocused();
});

test("M6-2, L-10, L-01: signing in at /sign-in leads to Home, and Home is at the address from then on", async ({ site }) => {
  const page = await site.browse();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill("new.person@school.example.edu");
  await page.getByRole("button", { name: "Email me a code" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check your email");
  await page.getByLabel("Code").fill(site.codeFor("new.person@school.example.edu"));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Username").fill("new_person");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your steelmen", level: 1 })).toBeVisible();
  await expect(page).toHaveURL("/");

  const scripts: string[] = [];
  page.on("request", (request) => scripts.push(request.url()));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Your steelmen", level: 1 })).toBeVisible();
  await expect(stage(page)).toHaveCount(0);
  // Someone signed in doesn't download the first page.
  expect(scripts.filter((url) => FIRST_PAGE_FILE.test(url))).toEqual([]);

  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Your steelmen", level: 1 })).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("M6-2, L-10, L-01: Continue with Google from /sign-in leads to Home", async ({ site }) => {
  const page = await site.browse();
  site.google.signedInAs({ sub: "109300000000000000077", email: "g.person@school.example.edu", emailVerified: true, name: "G Person" });
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await page.getByLabel("Username").fill("g_person");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your steelmen", level: 1 })).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("M6-2, L-10, L-01: when Google doesn't sign someone in, the address shows the sign-in card and why", async ({ site }) => {
  const page = await site.browse();
  await page.goto("/?error=email_not_verified");
  await expect(page.getByRole("alert")).toHaveText("Google couldn’t confirm your email. Use a code instead.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(stage(page)).toHaveCount(0);
});

test("M6-2, L-10: when the first page can't be downloaded, the sign-in card stands in for it", async ({ site }) => {
  const page = await site.browse();
  await page.route(FIRST_PAGE_FILE, (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByLabel("Email")).toBeFocused();
  // The browser logs the 404 itself; this test expects it.
  site.errors.length = 0;
});

test("M6-2, L-10, L-01: a first page the browser kept from before shows Home once the person has signed in", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await signInByCode(site, await page.context().newPage(), "ana.lu@school.example.edu", "ana_lu");
  await expect(stage(page)).toHaveCount(1);
  // As Back does, when the browser still has the page in memory.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.getByRole("heading", { name: "Your steelmen", level: 1 })).toBeVisible();
});

test("M6-2, L-10: a steelman's link still asks for sign-in right there, and opens the steelman afterwards", async ({ site }) => {
  const page = await site.browse();
  await page.goto(site.boardPath);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  await expect(stage(page)).toHaveCount(0);
  await signInByCode(site, page, "ana.lu@school.example.edu", "ana_lu");
  await expect(page).toHaveURL(site.boardPath);
});

test("M6-2, L-10: the page works by keyboard, and its links lead to the example and the privacy page", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip the introduction" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "About" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("main").getByRole("link", { name: "Sign in" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "How it works" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(async () => Number(await stage(page).getAttribute("data-shown"))).toBeCloseTo(3.5, 1);
  await page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL("/privacy");
});

test("M6-2, L-10: the example has its own address, and a screen reader hears the story there", async ({ site }) => {
  const page = await site.browse();
  await page.goto("/#example");
  await expect.poll(async () => Number(await stage(page).getAttribute("data-shown"))).toBeCloseTo(3.5, 1);
  const example = page.getByRole("group", { name: "Example" });
  await expect(example).toHaveAccessibleDescription(/People vote up and down on how much an argument matters\. The most important arguments rise to the top\./);
});

test("M6-2, L-10: a window that changes its height keeps the reader's place in the story", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await scrollTo(page, RANKED);
  await page.setViewportSize({ width: 1100, height: 500 });
  await expect.poll(() => page.evaluate(() => window.scrollY / window.innerHeight)).toBeCloseTo(RANKED, 1);
  await expect.poll(async () => Number(await stage(page).getAttribute("data-shown"))).toBeCloseTo(RANKED, 1);
});

for (const width of [1280, 375, 320]) {
  test(`M6-2, L-10: nothing on the page scrolls sideways at ${width} px, and it passes an accessibility scan`, async ({ site }) => {
    const page = await site.browse({ width });
    await opened(page);
    for (const at of [0, TOGETHER, RANKED, WORDED, SUPPORTED, RESULT]) {
      await scrollTo(page, at);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `at ${at}`).toBeLessThanOrEqual(0);
    }
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}

test("M6-3, L-10: scrolling orders the arguments, then the wordings, then shows what the evidence supports, and scrolling back undoes it", async ({ site }) => {
  const page = await site.browse();
  await opened(page);

  await scrollTo(page, 3.55);
  const before = await cards(page);
  await scrollTo(page, RANKED);
  const ranked = await cards(page);
  expect(ranked).toHaveLength(6);
  expect(ranked).not.toEqual(before);
  expect(ranked.slice(0, 2).sort()).toEqual(["AI could help us find cures sooner.", "We can’t yet tell whether a powerful AI is safe."]);
  expect(await caption(page)).toEqual(["The most important arguments rise to the top."]);

  await scrollTo(page, WORDED);
  expect(await cards(page, "x")).toEqual(["We check that AI is safe by testing it, but some models can already tell when they are being tested.", "Testing may not be enough to keep AI safe.", "We can’t yet tell whether a powerful AI is safe."]);
  expect(await caption(page)).toEqual(["The best wording moves to the front."]);

  await scrollTo(page, SUPPORTED);
  expect(await caption(page)).toEqual(["The evidence shows which claims hold up."]);
  await expect(page.locator(".fp-track .claim .pct")).toHaveText(["10%", "88%"]);

  await scrollTo(page, RESULT);
  expect(await cards(page)).toHaveLength(6);
  expect(await caption(page)).toEqual(["This leaves the strongest case for each side."]);

  await scrollTo(page, RANKED);
  expect(await cards(page)).toEqual(ranked);
  await scrollTo(page, 3.55);
  expect(await cards(page)).toEqual(before);
});

test("M6-3, L-10: nothing jumps: between two close moments, every part that stays in sight moves only a little", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  const parts = () =>
    page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>(".fp-track .map, .fp-track .q, .fp-track .head, .fp-track .card, .fp-track .claim, .fp-track .say, .fp-track .pill, .fp-track .end, .fp-track .name")]
          .map((part, i) => [i, part] as const)
          .filter(([, part]) => getComputedStyle(part).visibility === "visible" && Number(getComputedStyle(part).opacity) > 0.5)
          .map(([i, part]) => {
            // Where the map's own middle is drawn, because its box reaches far past the screen when it tilts.
            const { x, y } = part.classList.contains("map") ? { x: 0, y: parseFloat(part.style.top) } : part.getBoundingClientRect();
            return [`${i} ${part.className}`, [x, y]];
          }),
      ),
    );
  // Around the start and the end of every step, where one arrangement hands over to the next.
  for (const at of [2.3, 2.8, 3.15, 3.5, 3.6, 5.2, 5.5, 6.1, 7.25, 7.55, 8.25, 8.3, 9.5, 9.85, 10.5, 11]) {
    await scrollTo(page, at - 0.01);
    const before = await parts();
    await scrollTo(page, at + 0.01);
    const after = await parts();
    for (const [name, [x, y]] of Object.entries(before)) {
      const now = after[name];
      if (now) expect(Math.hypot(now[0]! - x!, now[1]! - y!), `${name} at ${at}`).toBeLessThan(30);
    }
  }
});

test("M6-3, L-10: a phone names both sides above the arguments, and the result shows one side and then the other", async ({ site }) => {
  const page = await site.browse({ phone: true });
  await opened(page);
  await scrollTo(page, RANKED);
  await expect(page.locator(".fp-track .tabs .on span")).toHaveText([/Slow it down/, /Keep going/]);
  await expect(page.locator(".fp-track .tabs")).toBeVisible();
  expect((await cards(page))[0]).toBe("We can’t yet tell whether a powerful AI is safe.");

  await scrollTo(page, RESULT);
  const first = await cards(page);
  expect(first).toHaveLength(3);
  expect(first[0]).toBe("We check that AI is safe by testing it, but some models can already tell when they are being tested.");
  await scrollTo(page, OTHER_SIDE);
  const second = await cards(page);
  expect(second).toHaveLength(3);
  expect(second[0]).toBe("If AI can speed up cures, every year of delay is a year that patients wait.");
});

test("M6-3, L-10: with reduced motion, the same story stands still and complete", async ({ site }) => {
  for (const phone of [false, true]) {
    const page = await site.browse(phone ? { phone: true } : {});
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const stills = page.locator(".fp-still");
    await expect(stills).toHaveCount(phone ? 8 : 7);
    await expect(stage(page)).toBeHidden();
    const said = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".fp-still .say p")].filter((line) => getComputedStyle(line).visibility === "visible" && Number(getComputedStyle(line).opacity) > 0.9).map((line) => line.textContent));
    const result = "This leaves the strongest case for each side.";
    expect(said).toEqual(["The most important arguments rise to the top.", "The best wording moves to the front.", "The evidence shows which claims hold up.", result, ...(phone ? [result] : [])]);
    await page.context().close();
  }
});

test("M6-3, L-10: the page says the votes are made up, and its one source is real and linked", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  await expect(page.getByRole("contentinfo")).toContainText("The votes in the example are made up.");
  await expect(page.getByRole("link", { name: "International AI Safety Report 2026" }).first()).toHaveAttribute("href", "https://internationalaisafetyreport.org/publication/international-ai-safety-report-2026");
});

test("M6-3, L-10: the words stay at 4.5 to 1 or better over the dots and the canvas", async ({ site }) => {
  const page = await site.browse();
  await opened(page);
  for (const [at, words] of [[0, ".mark"], [TOGETHER, ".purpose, .fp-track .together"], [RANKED, ".say p"], [WORDED, ".say p"], [SUPPORTED, ".say p"], [RESULT, ".say p"]] as const) {
    await scrollTo(page, at);
    // Once the title's letters have risen in.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((each) => each.effect?.getTiming().iterations !== Infinity && each.playState === "running").length)).toBe(0);
    expect(await worstContrast(page, `.fp-track ${words}`), `at ${at}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("M6-3, L-10: an accessibility scan finds enough contrast in the picture's small text at every step", async ({ site }) => {
  const page = await site.browse({ width: 375 });
  await opened(page);
  for (const at of [RANKED, WORDED, SUPPORTED, RESULT, OTHER_SIDE]) {
    await scrollTo(page, at);
    // The scan skips what screen readers don't get, so the picture joins in for it.
    await page.evaluate(() => document.querySelector(".fp-track .stage")!.removeAttribute("aria-hidden"));
    const results = await new AxeBuilder({ page }).include(".fp-track").withRules(["color-contrast"]).analyze();
    expect(results.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary}`)), `at ${at}`).toEqual([]);
  }
});

/** The contrast of ink with the darkest point behind some words: the words are hidden, and what is under them is measured. */
async function worstContrast(page: Page, words: string): Promise<number> {
  const boxes = await page.evaluate((selector) => {
    const found: number[][] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const style = getComputedStyle(element);
      if (style.visibility !== "visible" || Number(style.opacity) < 0.9) continue;
      const range = document.createRange();
      range.selectNodeContents(element);
      for (const box of range.getClientRects()) if (box.width > 8 && box.height > 8) found.push([box.x, box.y + box.height * 0.15, box.width, box.height * 0.7].map(Math.round));
      element.dataset.hid = "";
      element.style.color = "transparent";
    }
    return found;
  }, words);
  expect(boxes.length).toBeGreaterThan(0);
  const picture = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ([shot, where]) => {
      for (const element of document.querySelectorAll<HTMLElement>("[data-hid]")) {
        element.style.color = "";
        delete element.dataset.hid;
      }
      const image = new Image();
      image.src = `data:image/png;base64,${shot}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const linear = (value: number) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
      let darkest = 1;
      for (const [x, y, width, height] of where) {
        const { data } = context.getImageData(x!, y!, width!, height!);
        for (let i = 0; i < data.length; i += 4) darkest = Math.min(darkest, 0.2126 * linear(data[i]!) + 0.7152 * linear(data[i + 1]!) + 0.0722 * linear(data[i + 2]!));
      }
      return (darkest + 0.05) / (linear(36) + 0.05);
    },
    [picture, boxes] as const,
  );
}

test.describe("while the analytics notice asks", () => {
  test.use({ analytics: true });

  for (const width of [1280, 375]) {
    test(`M6-2, L-10, M-08: at ${width} px the picture makes room for the notice, so neither covers the other`, async ({ site }) => {
      const page = await site.browse({ width });
      await quietPostHog(page);
      await opened(page);
      const notice = page.getByRole("region", { name: "Analytics" });
      await expect(notice).toBeVisible();
      await scrollTo(page, RANKED);
      const line = page.locator(".fp-track .say p").first();
      const covered = async () => {
        const [a, b] = [await line.boundingBox(), await notice.boundingBox()];
        return a!.y + a!.height > b!.y;
      };
      expect(await covered()).toBe(false);
      await notice.getByRole("button", { name: "OK" }).click();
      await expect(notice).toHaveCount(0);
    });
  }

  for (const size of [
    { width: 667, height: 375 },
    { width: 320, height: 256 },
  ]) {
    test(`M6-2, L-10, M-08: at ${size.width} by ${size.height} px, with no room for both, the board stays upright and in reading order`, async ({ site }) => {
      const page = await site.browse();
      await page.setViewportSize(size);
      await quietPostHog(page);
      await opened(page);
      await expect(page.getByRole("region", { name: "Analytics" })).toBeVisible();
      for (const at of [RANKED, RESULT]) {
        await scrollTo(page, at);
        const [question, first] = [await page.locator(".fp-track .q").boundingBox(), await page.locator(".fp-track .tabs").boundingBox()];
        expect(question!.height, `at ${at}`).toBeGreaterThan(5);
        expect(question!.y, `at ${at}`).toBeGreaterThanOrEqual(0);
        expect(first!.y, `at ${at}`).toBeGreaterThan(question!.y);
      }
      await scrollTo(page, SUPPORTED);
      const scale = await page.locator(".fp-track .claim").first().evaluate((claim) => new DOMMatrix(getComputedStyle(claim).transform).a);
      expect(scale).toBeGreaterThan(0.05);
    });
  }

  test("M6-2, L-10, M-08: a session replay leaves the moving picture out", async ({ site }) => {
    const page = await site.browse();
    await quietPostHog(page);
    await opened(page);
    await expect(stage(page)).toHaveClass(/ph-no-capture/);
  });
});
