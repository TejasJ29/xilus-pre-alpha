# Connect your Codex

Codex can build steps in this app with your own ChatGPT account. It is off until you switch it on.

**You need Claude Code too.** Claude makes the plan, checks the work and talks with you. Codex only builds steps;
the app cannot run on Codex alone.

## Steps

1. **Install Codex** with its own installer, not with npm (on Windows the app cannot start the npm version).
   - Windows, in PowerShell: `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"`
   - Mac or Linux: `curl -fsSL https://chatgpt.com/codex/install.sh | sh`
2. **Restart the app**, so that it finds Codex.
3. **Open the settings**: Settings > Connectors in Tessera, or Settings > AI tools in Studio.
4. **Sign in for this app.** Copy the sign-in command that stands under Codex, run it in a terminal, and press
   **Check again**. Do this also if you use Codex already: this app keeps its own sign-in and leaves yours alone. A
   plain `codex login` does not count here.
5. **Switch Codex on**, choose a model, and read what it means. The app then tests for up to a minute whether Codex
   keeps to its limits.

From then on the Lead prefers Codex for screens, layout and style. You can also give a step to it yourself.

## Good to know

- **It is new.** It was tested with the real Codex 0.180.0 and a pretend AI, never yet with a real account, and not
  yet on Windows. Start with a small test project and look closely at the first results.
- **A newer Codex** may be refused until this app has been adapted. That is on purpose.
- **Your usage at OpenAI** is yours: it counts against your ChatGPT plan, or costs money with an API key. The limits
  in this app only watch Claude. Your plan may not have every model in the list.
- **Your code** goes to OpenAI for the steps that Codex works on.
- **A work account** may not work: that has not been tested, and a computer whose Codex settings a company manages is
  refused.
- **Never share the `data` folder.** Your Codex sign-in is in there.
