// Hidden text written in ordinary but awkward markup (M4a-1, K-02). Each case
// below hides text from a person reading the page in a browser, so none of it
// may reach the saved text, where a model's quote could be found in it.

import { describe, expect, test } from "vitest";
import { htmlToText } from "../../src/ai/html-text.ts";

const visible = "The visible sentence stays in the saved text.";

function saved(hidden: string): string {
  return htmlToText(`<body><p>${visible}</p>${hidden}<p>After.</p></body>`).text;
}

describe("hidden text in awkward markup", () => {
  test.each([
    ["a '>' inside a double-quoted attribute", '<div title="a>b" hidden>SECRET one</div>'],
    ["a '>' inside a single-quoted attribute", "<div data-x='>' style=\"display:none\">SECRET two</div>"],
    ["a self-closing slash on a hidden div", "<div hidden/>SECRET four</div>"],
    ["a self-closing slash on a display:none div", '<div style="display:none"/>SECRET HIDDEN TEXT</div>'],
    ["a self-closing slash with a space on a hidden span", "<span hidden />ALSO SECRET</span>"],
    ["a close tag inside a comment", "<div hidden><!-- </div> -->SECRET five</div>"],
    ["a close tag inside an attribute", '<div hidden><span title="</div>">x</span>SECRET six</div>'],
    ["a close tag inside a script", '<div hidden><script>"</div>"</script>SECRET seven</div>'],
    ["an open tag of 5,000 characters", `<div hidden data-x="${"A".repeat(5000)}">SECRET three</div>`],
    ["a self-closing slash on a hidden title-like raw element", "<xmp hidden/>SECRET raw</xmp>"],
  ])("M4a-1, K-02: text hidden behind %s is dropped", (_name, hidden) => {
    const text = saved(hidden);
    expect(text).toContain(visible);
    expect(text).toContain("After.");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("AAAA");
  });

  test("M4a-1, K-02: a '>' inside a quoted attribute of an aria-hidden span in an article is dropped", () => {
    const page = htmlToText(`<article><p>${visible}</p><span alt=">" aria-hidden="true">SECRET three</span><p>After.</p></article>`);
    expect(page.text).toBe(`${visible}\nAfter.`);
  });

  test.each([
    ["opacity:.0", '<div style="opacity:.0">SECRET</div>'],
    ["opacity:0%", '<div style="opacity:0%">SECRET</div>'],
    ["font-size:0.0px", '<div style="font-size:0.0px">SECRET</div>'],
    ["an offset in em", '<div style="position:absolute;left:-999em">SECRET</div>'],
    ["an offset to the right", '<div style="position:absolute;right:-9999px">SECRET</div>'],
    ["a negative text-indent", '<div style="text-indent:-9999px">SECRET</div>'],
    ["visibility:collapse", '<div style="visibility:collapse">SECRET</div>'],
    ["a CSS comment before the rule", '<div style="/**/display:none">SECRET</div>'],
    ["an entity for the colon", '<div style="display&colon;none">SECRET</div>'],
    ["display:none !important", '<div style="display:none !important">SECRET</div>'],
    ["a clip rectangle of nothing", '<span style="position:absolute;clip:rect(0,0,0,0);width:1px;height:1px;overflow:hidden">SECRET</span>'],
    ["a one-pixel box with its overflow hidden", '<span style="width:1px;height:1px;overflow:hidden">SECRET</span>'],
    ["a closed details element", "<details><summary>More</summary>SECRET</details>"],
    ["a dialog that isn't open", "<dialog>SECRET</dialog>"],
    ["noembed", "<noembed>SECRET</noembed>"],
    ["a bogus comment", "</ SECRET>"],
  ])("M4a-1, K-02: text hidden by %s is dropped", (_name, hidden) => {
    const text = saved(hidden);
    expect(text).toContain(visible);
    expect(text).toContain("After.");
    expect(text).not.toContain("SECRET");
  });

  test("M4a-1, K-02: an open details element and an open dialog are kept", () => {
    expect(saved("<details open><summary>More</summary>Shown words.</details>")).toContain("Shown words.");
    expect(saved("<dialog open>Shown words.</dialog>")).toContain("Shown words.");
    expect(saved('<div style="opacity:0.5;left:-5px;position:relative">Shown words.</div>')).toContain("Shown words.");
  });

  test("M4a-1, K-02: a hidden paragraph whose close tag is left out hides only itself", () => {
    const tail = "Visible tail sentence. ".repeat(40);
    const page = htmlToText(`<article><p>${visible}</p><p hidden>unclosed hidden<p>${tail}</p><ul><li hidden>hidden item<li>Shown item.</ul></article>`);
    expect(page.text).toContain("Visible tail sentence.");
    expect(page.text).toContain("Shown item.");
    expect(page.text).not.toContain("unclosed hidden");
    expect(page.text).not.toContain("hidden item");
  });

  test.each([
    ["a list nested inside a hidden list item", "<ul><li hidden><ul><li>SECRET nested</li></ul>SECRET after</li></ul>"],
    ["a stray close tag inside a hidden paragraph", "<p hidden>SECRET one</div>SECRET two</p>"],
    ["a table inside a hidden paragraph", "<p hidden><table><tr><td><div>SECRET cell</div></td></tr></table>SECRET after</p>"],
    ["a hidden term whose close tag is left out", "<dl><dt hidden>SECRET term<dd>Shown words.</dl>"],
  ])("M4a-1, K-02: an element whose close tag may be left out still hides %s", (_name, hidden) => {
    const text = saved(hidden);
    expect(text).toContain(visible);
    expect(text).toContain("After.");
    expect(text).not.toContain("SECRET");
  });

  test("M4a-1, K-02: an ordinary tag with a '>' in an attribute keeps its text whole", () => {
    expect(saved('<p title="a > b">Shown words.</p>')).toContain("Shown words.");
    expect(saved('<p title="a > b">Shown words.</p>')).not.toContain("b\"");
  });

  test("M4a-1, K-02: an image whose open tag is over 4 KiB doesn't hide the rest of the page", () => {
    expect(saved(`<img src="data:image/png;base64,${"A".repeat(6000)}"><p>Shown words.</p>`)).toContain("Shown words.");
  });

  test("M4a-1, K-02: a self-closed svg ends where it closes, as browsers read it", () => {
    expect(saved('<svg width="10"/><p>Shown words.</p>')).toContain("Shown words.");
  });

  test.each([
    ["a quoted attribute that never closes", '<div title="'],
    ["hidden elements nested deep", "<div hidden>".repeat(5000)],
    ["a comment inside a hidden element that never closes", "<div hidden><!--"],
    ["tags that open with a quote again and again", '<p a="x">'.repeat(100_000)],
  ])("M4a-1, K-02: 10 MiB of %s finishes in under 2 seconds", (_name, unit) => {
    const html = `<p>${visible}</p>` + unit.repeat(Math.ceil((10 * 1024 * 1024) / unit.length));
    const started = performance.now();
    const page = htmlToText(html);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(page.text).toContain(visible);
  });
});
