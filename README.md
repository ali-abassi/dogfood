<div align="center">

<img src="public/logo.svg" width="80" height="80" alt="Dogfood’s folded-ear dog logo">

# Build with agents. Know what works.

**Dogfood is a local workspace for planning an app, directing coding agents and checking what actually works.**

It is for one developer building with Claude Code or Codex who wants proof of what works, not just an agent saying it is done.

[Quickstart](#quickstart) · [Workflow](#the-workflow) · [Agents](#work-with-your-agents) · [Docs](#docs)

<img src="docs/images/workflow.svg" width="800" alt="Four connected steps: agree on scope with Vision and Plan, start Claude Code or Codex in an isolated worktree, inspect and explicitly apply/save changes, then verify the outcome with captures and checks. Pinned feedback returns to the same conversation.">

</div>

## Quickstart

Requires **Node 22.12+**. No API key or dependency installation is needed for the demo.

```sh
git clone https://github.com/ali-abassi/dogfood.git
cd dogfood
npm run demo
```

<img src="docs/images/demo.gif" width="960" alt="npm run demo starts Dogfood, then a browser shows the Tidepool overview, one page’s report and the project map">

<sub>A real run of the demo. Waits over 1.5 seconds are shortened.</sub>

Open **[localhost:4321](http://127.0.0.1:4321)**. Tidepool is a fictional swim school showing useful, incomplete and failed QA states. Your projects and review artifacts stay in git-ignored `data/`, and the demo runs from its own copy in `data/demo` (delete that folder to start over). **Check all pages** and the next step need a browser: `npm i -g agent-browser && agent-browser install`.

The demo also serves its sample site on port 4380. If that port is busy, run `DOGFOOD_DEMO_SITE_PORT=4381 npm run demo`. To run a second demo beside the first, set both ports: `DOGFOOD_PORT=4322 DOGFOOD_DEMO_SITE_PORT=4381 npm run demo`. Each site port keeps its own copy, so one demo cannot change another.

### Use it on your app

Start your app, then in the Dogfood folder:

```sh
npm run onboard -- http://localhost:3000 --name "My App"
npm start
```

The first command finds your pages, screenshots each on a computer and a phone, and records what it measured; expect several seconds a page. Later, **Check all pages** or `npm run scan -- my-app` checks those pages again. If port 4321 is taken, run `DOGFOOD_PORT=4322 npm start`.

## The workflow

1. **Agree on the scope.** Start with an idea, answer the Discovery questions, define pages and features, then review the current Vision and Plan. New projects need that reviewed baseline before a build starts. Existing projects can connect without pretending discovery is complete.
2. **Give your agent an outcome.** Link a task, page or feature; choose to build, explore the idea, or review and test; then choose Claude Code or Codex. Save the request for later or explicitly start it. The agent works in an isolated session and returns a result for review.
3. **Review the actual change.** Read the patch and safe HTML preview. Explicitly apply and save reviewed source. Pin feedback to a screenshot and continue the same conversation.
4. **Prove the result.** Try the real flow, record captures and check results, and resolve findings after a retest. The project map connects scope → work → evidence; Overview tells you what needs attention next.

**A request is a conversation; a task is a planned outcome; QA is evidence about a page or feature.** Finishing a request does not accept its task or page. An audit can finish with failures. Acceptance requires current source and environment, the required evidence, passing answers and no unresolved findings. It does not deploy your app or certify an untested integration.

## Work with your agents

**Sending work from the board needs `pal`, a dispatcher that is not publicly available.** Without it you can still save requests, and each one shows the command that hands it to your own agent, but the board cannot start them. Everything else works, and your own agent can use Dogfood through the CLI, the skill or MCP. With `pal`, the board uses your existing Claude Code or Codex sign-in. Browser checks need `agent-browser`; optional AI opinions need their configured paid provider and an explicit usage action.

For terminal access from this checkout:

```sh
npm link
dogfood --help
```

Or give your coding agent the [Dogfood skill](skills/dogfood/SKILL.md). The [CLI guide](docs/cli.md) covers setup diagnostics, tasks, native requests and MCP configuration. **Work myself** claims a task; **Send to agent** delegates it. Notes never start work.

## Evidence for the whole project

| You need to know | Dogfood keeps together |
| --- | --- |
| What are we building? | Discovery answers, Vision, Plan and reviewed scope. |
| What is happening now? | Tasks, agent conversations, blockers and review decisions. |
| How does it connect? | A product map of pages, features, work and evidence; optional saved Graphify context. |
| What should change? | Screenshot pins linked to findings and agent requests. |
| What is actually proven? | Attributed checks, captures, source/build context and explicit gaps. |

Web projects use browser pages and desktop/phone captures. Native app evidence follows its own screen, device and build contract—see [native app setup and limits](docs/native-apps.md). A simulator screenshot is not a physical-device or live-service pass.

## Local by design

- The server binds to loopback. This is a trusted **single-user local workbench**, not a hosted team service or an OS sandbox.
- Start/send, source apply and source save are explicit actions. They do not automatically push, publish, deploy or accept QA. Native-context safeguards prevent accidental self-approval; code running as the same OS user retains local access.
- Screenshots and AI opinions describe what was seen. They do not prove behavior, security, delivery, purchases or production readiness.
- Changed source, captures, environment or review rules can require a recheck. Historical evidence remains readable; paid reviews are not rerun automatically.
- Keep credentials out of cards, source and public artifacts. Preserve existing accounts, browser sessions and project data.

## Docs

[CLI & MCP](docs/cli.md) · [Agent board](docs/agent-board.md) · [Discovery](docs/discovery.md) · [Native apps](docs/native-apps.md) · [Detailed QA reference](docs/reference.md) · [Agent skill](skills/dogfood/SKILL.md)

The interface is plain HTML/CSS/ES modules with a dependency-free Node server. `npm test`, `npm run check` and `npm run lint` cover native logic, syntax/data and function complexity; `npm run test:acceptance` exercises controlled browser flows. Those checks establish their recorded scope, not every project’s live integrations.

[MIT](LICENSE)
