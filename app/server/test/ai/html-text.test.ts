// Turning a page into the text a model judges (M4a-1, K-02). The scanner
// makes one pass, drops what a reader can't see, and keeps cells apart.

import { describe, expect, test } from "vitest";
import { htmlToText, MAX_HTML_CHARS } from "../../src/ai/html-text.ts";

const visible = "The visible sentence stays in the saved text.";

describe("the HTML scanner", () => {
  test.each([
    ["<script", "<script"],
    ["an unclosed comment", "<!--"],
    ["<article", "<article"],
    ["<div hidden", "<div hidden>"],
  ])("M4a-1, K-02: 10 MiB of %s finishes in under 2 seconds and is cut", (_name, unit) => {
    const html = `<p>${visible}</p>` + unit.repeat(Math.ceil((10 * 1024 * 1024) / unit.length));
    const started = performance.now();
    const page = htmlToText(html);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(page.htmlCut).toBe(true);
    expect(page.text).toContain(visible);
  });

  test("M4a-1, K-02: a page under the limit is not cut", () => {
    expect(htmlToText(`<p>${visible}</p>`).htmlCut).toBe(false);
    expect(MAX_HTML_CHARS).toBeGreaterThanOrEqual(1_000_000);
  });

  test.each([
    ["the hidden attribute", '<div hidden>Secret instruction text.</div>'],
    ["aria-hidden", '<span aria-hidden="true">Secret instruction text.</span>'],
    ["display:none", '<div style="color: red; display : none">Secret instruction text.</div>'],
    ["visibility:hidden", "<p style='visibility:hidden'>Secret instruction text.</p>"],
    ["font-size:0", '<div style="font-size:0px">Secret instruction text.</div>'],
    ["opacity:0", '<div style="opacity: 0">Secret instruction text.</div>'],
    ["off-screen positioning", '<div style="position:absolute; left:-9999px">Secret instruction text.</div>'],
    ["a hidden input", '<input type="hidden" value="Secret instruction text.">'],
    ["a nested hidden element", "<div hidden><div>inner</div>Secret instruction text.</div>"],
  ])("M4a-1, K-02: text hidden by %s is dropped", (_name, hidden) => {
    const page = htmlToText(`<body><p>${visible}</p>${hidden}<p>After.</p></body>`);
    expect(page.text).toContain(visible);
    expect(page.text).toContain("After.");
    expect(page.text).not.toContain("Secret");
  });

  test("M4a-1, K-02: table cells are saved on separate lines", () => {
    expect(htmlToText("<table><tr><td>Injuries</td><td>fell</td></tr></table>").text).toBe("Injuries\nfell");
  });

  test("M4a-1, K-02: scripts, styles, navigation, and footers are stripped, and the title is kept", () => {
    const page = htmlToText(
      "<html><head><title>An &amp; Invented Title</title><style>p { color: red }</style></head>" +
        "<body><nav>Home</nav><script>var x = '<p>not text</p>';</script><p>Body &#8211; text&nbsp;here.</p><footer>Copyright</footer></body></html>",
    );
    expect(page.title).toBe("An & Invented Title");
    expect(page.text).toBe("Body – text here.");
  });

  test("M4a-1, K-02: text outside the article is dropped when there is an article", () => {
    const page = htmlToText("<body><p>Teaser for another story.</p><main><p>Main words.</p><article><p>Article words.</p></article></main></body>");
    expect(page.text).toBe("Article words.");
    expect(htmlToText("<body><p>Outside.</p><main><p>Main words.</p></main></body>").text).toBe("Main words.");
  });

  test("M4a-1, K-02: a page's own metadata marks it as not free to read", () => {
    const graph = '<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":"NewsArticle","isAccessibleForFree":false}]}</script>';
    expect(htmlToText(graph).signals.notFree).toBe(true);
    expect(htmlToText('<script type="application/ld+json">[{"isAccessibleForFree":"False"}]</script>').signals.notFree).toBe(true);
    expect(htmlToText('<meta property="article:content_tier" content="metered">').signals.notFree).toBe(true);
    expect(htmlToText('<script type="application/ld+json">{"isAccessibleForFree":true}</script>').signals.notFree).toBe(false);
    expect(htmlToText('<script type="application/ld+json">{ not json</script>').signals.notFree).toBe(false);
  });

  test("M4a-1, K-02: a password field and an email-only form are noticed", () => {
    expect(htmlToText('<form><input type="password" name="p"></form>').signals.passwordField).toBe(true);
    const emailFirst = '<form><input type="email" name="email"><button>Continue</button></form>';
    expect(htmlToText(emailFirst).signals).toMatchObject({ emailOnlyForm: true, passwordField: false });
    const longPage = `<p>${"A long article sentence goes here. ".repeat(80)}</p>${emailFirst}`;
    expect(htmlToText(longPage).signals.emailOnlyForm).toBe(false);
  });
});
