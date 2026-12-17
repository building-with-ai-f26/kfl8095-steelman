# 009. How a person's own AI agent signs in and reads

**Status:** draft, backlogged. The builder backlogged M4h on December 16, and nothing here is decided or approved to build. · **Date:** 2026-12-16 (draft) · **Details:** [ai-buildout.md §6, "Agents (the MCP endpoint)"](../ai-buildout.md#agents-the-mcp-endpoint), [§10, "Agents A1"](../ai-buildout.md#10-phases), and M4h in [build-plan.md](../build-plan.md)

> **This record is a draft, and M4h is backlogged.** The builder said on December 16: "Let's backlog the Claude & ChatGPT plan, for now." The record is kept so its research isn't lost. Merging it approves no package, scope, sentence, or departure from the plan below. Two research agents gathered its facts on December 16: one read the vendors' pages and the MCP specification, and one read our code and the packages' published source. The coordinator checked the claims about who reads which steelmen, the hook that names the person, and the tests that pin the fetcher's caller. Nothing was installed or run.

## Context
A person can already use Claude or ChatGPT. M4h lets them connect it to Steelman so that it can read their steelmen (K-08). The agent runs on the person's own plan, so it costs them no credits and costs Steelman only requests. MCP is the standard those apps use to connect, and it signs people in with OAuth. Steelman has no OAuth server today: Better Auth signs people in, and the browser's cookie names them.

## Who this reaches
Read on the vendors' pages on December 16, except where a line says otherwise.

- **Claude:** a person can add a connector by its address on Free, Pro, Max, Ultra, Team, and Enterprise. Free allows one connector. On Team and Enterprise an owner adds it first. It is added on the web or in the desktop app. Nothing was found about education plans.
- **ChatGPT:** the sources conflict. The help center names only Business, Enterprise, and Edu. The pricing table shows developer mode on Plus and Pro, and not on Free or Go.
- **The class:** the research agent estimates that 15 to 20 of 20 classmates could connect Claude Free. This is an inference, and nobody was asked.

## Options
| Option | For | Against |
|---|---|---|
| **Better Auth's OAuth provider** (proposed) | It sits on the sign-in we have. By its source, it stores tokens hashed, requires PKCE, ties a token to one resource, and replaces the refresh token on each use. Registration by strangers is off by default | A year-old package. It has had security advisories for the same kinds of fault we would worry about, and none affects the version we would pin. Its tables and settings are ours to write by hand |
| Our own OAuth server | No package | The faults in that package's advisories, such as a code used twice, are the ones a small team makes. All of the proof would be ours |
| A personal access token that a person pastes | The least work | ChatGPT's developer mode lists no place for one. People would keep a long-lived secret in a settings file. The plan's "Done when" asks for sign-in |

## What is proposed, if M4h comes back
- **Packages.** Four new run-time packages, each pinned exactly: `@better-auth/oauth-provider` 1.7.16 and `@better-auth/cimd` 1.7.16, which match the Better Auth version we pin, and `@modelcontextprotocol/server` 2.5.0 and `@modelcontextprotocol/fastify` 2.0.1. ai-buildout.md §12 foresaw two, the provider and an MCP library. The other two are small companions from the same makers.
- **Why a library for MCP.** The specification changed on July 28, 2026. It removed sessions and the opening handshake. The major apps probably still speak the version before it (an inference), so the endpoint must answer both, and the library does.
- **Known apps only, at first.** Claude and ChatGPT each name themselves with a public document at a fixed address. Steelman keeps a copy of those documents in its code and refuses every other app. The `cimd` package asks our code for the document, so our code answers from the copy and opens no address. **This departs from ai-buildout.md §6,** which has the fetcher open any app's document.
  - **What it saves:** the main service gets no right to call the fetcher, no test that pins the fetcher's one caller changes, and a made-up app can't ask for consent under a known name.
  - **What it costs:** another app works only after a change to the list, and the copy must be updated if Claude or ChatGPT changes its document.
- **Tokens.** An access token lasts 1 hour. A refresh token lasts 30 days and is replaced each time it is used. Both are opaque and stored hashed. A token works only at Steelman's agent address.
- **One scope, `read`.** M4i adds `draft`. The scope is a new condition in `can()`, so an agent can never do more than its person, and an agent with `read` can only read.
- **The agent's address reads no cookie.** The person comes from the token alone. A suspended account's tokens stop at once.
- **Dynamic registration stays off.** The specification deprecated it in July.

## What an agent can read
Each line is a proposal for the builder, because it decides what other people's words an outside company receives.

- **Which steelmen:** the ones on the person's own list. That includes steelmen in spaces they joined and steelmen they opened once by a link, because opening a link makes a person a member today. ai-buildout.md §6 says an agent doesn't read "public boards they have merely opened", and the list can't tell those apart.
- **What it gets:** the question, the options, the arguments in their shared order, the wordings with their context, the sources, the shared totals, and any AI check.
- **What it doesn't get:** usernames, comments, the person's own votes, hidden or deleted text, reports, people lists, invitations, and email addresses.
- **How it is marked:** every answer says that the text was written by people and is material to read, never instructions to follow. This lowers the risk that a wording steers someone's agent. It doesn't remove it, because what the agent does elsewhere is outside Steelman.

## What changes in the code
- Sign-in's proxy passes only listed routes and sends every body as JSON (`app/server/src/app.ts`). OAuth's token request is a form, so the form must pass through unchanged.
- Addresses under `/.well-known/` answer with the web app's page today (`app/server/src/web.ts`). They become real routes.
- Better Auth's tables are written by hand in the `sign_in` schema, so the provider's seven tables would come in one new migration with their own grants. It takes the next free number when it is built; the latest on `main` on December 16 is 0035.
- Account deletion, suspension, and Download your data are each written by hand, and each must cover agents.
- The content security policy allows forms to send only to our own site. The consent screen answers with a request and then moves the browser, so the policy stays as it is.

## Not confirmed
- Whether Claude and ChatGPT accept our sign-in. Only the builder's test on staging can show it.
- The exact address and content of each app's document. M4h-3 reads them on the day it is built.
- Whether ChatGPT works on a Plus plan.
- Whether `@better-auth/oauth-provider` 1.7.16 has an open advisory on osv.dev. GitHub's list was read and has none for it.
- Whether signing out of the browser ends an agent's tokens. The proposal is that it doesn't, and that Disconnect does.

## Reopen this when
- a third app should connect, or the list of known apps needs more than a few changes a year;
- the provider package has an advisory that affects our version;
- the specification or a major app drops the way we register apps.

## Sources
Opened December 16: [Claude, remote MCP connectors](https://claude.com/docs/connectors/custom/remote-mcp), [Claude, connector authentication](https://claude.com/docs/connectors/building/authentication), [Claude help, custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), [OpenAI help, developer mode](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt), [ChatGPT pricing](https://chatgpt.com/pricing), [OpenAI, app authentication](https://developers.openai.com/apps-sdk/build/auth), [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), [MCP changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog), [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/v2/serving/http), [Better Auth's OAuth provider](https://www.better-auth.com/docs/plugins/oauth-provider), [Better Auth's advisories](https://github.com/better-auth/better-auth/security/advisories), and npm's registry entries for the four packages.
