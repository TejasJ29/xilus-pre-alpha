# Use Codex

You can use this app with Codex alone, with your own ChatGPT account. **You do not need Claude.** Codex then leads,
builds, checks the work and talks with you. If you have both, Codex can also just build, or only review.

> **Not tested with a real account yet.** So far this only ran with a pretend Codex. Start with a small test project,
> and look closely at the first results.

## Steps

1. **Install Codex** with its own installer, not with npm (on Windows the app cannot start the npm version).
   - Windows, in PowerShell: `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"`
   - Mac or Linux: `curl -fsSL https://chatgpt.com/codex/install.sh | sh`
2. **Start the app** with `npm start`. If it was running already, restart it, so that it finds Codex.
3. **Sign in for this app.** The window **Connect your AI** shows a sign-in command under Codex. Copy it, run it in
   a terminal, and press **Check again**. Do this also if you use Codex already: this app keeps its own sign-in and
   leaves yours alone. A plain `codex login` does not count here.
4. **Choose who leads.** Pick one of the models that your Codex offers, and read what it means. The app then tests for up
   to a minute whether Codex keeps to its limits.
5. **Start building.** Codex now does every job, with that model.

You can change the rest later in **Settings > Connectors** in Tessera: who reviews, who answers in the chat, and who
builds.

## With Claude as the Lead

Codex can be an extra builder. Switch it on in **Settings > Connectors**, choose a model and read what it means. The Lead
then prefers it for screens, layout and style, and you can give a step to it yourself.

## Good to know

- **Your code goes to OpenAI**, for everything that Codex does: with Codex as the Lead, that is every plan, step, review
  and chat about your project.
- **You pay OpenAI yourself.** The work counts against your ChatGPT plan, or costs money with an API key. The allowance
  limits in this app only watch Claude, so they do not stop Codex. Your plan may not have every model in the list.
- **See how much you used.** The menu **AI usage** in the sidebar shows the limits of your ChatGPT plan as Codex reports
  them, after it has worked once, and the tokens of the last 24 hours. With an API key there are only the tokens.
- **When Codex leads, reviews or chats it can only read.** It gets no tool that changes a file, and the app refuses the
  work if it tries.
- **Switched off means off.** Nothing more is sent to Codex then. If it leads, the app waits until you switch it on again
  or choose another Lead.
- **A newer Codex** may be refused until this app has been adapted to it. That is on purpose. It was made with Codex
  0.180.0, and not yet tried on Windows.
- **A work account** may not work: that has not been tested, and a computer whose Codex settings a company manages is
  refused.
- **Never share the `data` folder.** Your Codex sign-in is in there.
