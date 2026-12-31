# Xilus (pre-alpha stage)

A control room for AI coding agents, on your own computer. You say what you want, a lead agent splits it into
steps, agents build them, and nothing goes into your project without your yes.

> **Pre-alpha:** this is a very early test version. Things will break and change. Try it on small projects first,
> and keep a copy of anything you care about.

## What you need

1. **[Node](https://nodejs.org) 22.18 or newer.** It brings npm with it.
2. **[Git](https://git-scm.com).**
3. **One AI, with your own account.** One of these is enough, and you can use more:
   - **[Claude Code](https://code.claude.com/docs).** Run `claude` once in a terminal and sign in.
   - **Codex**, with your ChatGPT account: see [CODEX.md](CODEX.md). It is new here, and so far only tested with a
     pretend Codex, never with a real account.
   - **[OpenCode](https://opencode.ai)**, with a model you connected in it. It too was only tested with a pretend AI.

## Start it

Get the code, in a terminal:

```
git clone https://github.com/TejasJ29/xilus-pre-alpha.git
cd xilus-pre-alpha
npm start
```

The first start takes a minute or two, because it installs the packages. Then the app opens in your browser. The
window **Connect your AI** shows what is ready and what is left to do. On Windows you can also double-click `start.cmd`.

You only choose **who leads**: for example Claude Opus, or a model of your Codex or OpenCode. The Lead makes the plans and talks with
you. Who reviews, who answers in the chat and who builds is set for you. You can change it later in **Settings >
Connectors**.

Keep the terminal open while you use the app. **Ctrl+C** stops it.

## Get a newer version

Stop the app with **Ctrl+C**. Then, in its folder:

```
git pull
npm ci
npm start
```

## Your first app

1. In the start window, choose a template.
2. Say what you want, for example: _"A small notes app. Plain HTML, CSS and JavaScript, no libraries."_
3. Read the plan the Lead makes, and start it. To think it through first, switch on **Plan mode** at the message box
   (Tessera): the Lead writes the plan in the chat, and nothing is made of it until you press **Use this plan**.
   At every message box you can choose which AI answers (Claude, OpenAI through Codex, or OpenCode), and attach
   pictures and text files: press **+**, drop them on the page or paste them. Only the AI in the chat sees them.
4. The agents build, and their work is checked and reviewed. If a step gets stuck, the app says why.
5. When all steps are done, look at the result: **Open preview** in the window "The whole plan" (Tessera), or **Try it
   out** (Studio).
6. Happy with it? Bring it into `main`. The files are then in `sandbox/hello-repo`; for a simple web page, open its
   `index.html`.

## Two pages, the same work

`npm start` opens **Tessera**: the chat with the Lead, and the steps beside it. `npm start -- studio` opens **Studio**, with
every step as a row. To switch, click the name of the other one: at the bottom left in Tessera, at the top right in Studio.

In the sidebar of Tessera:

- **Canvas** shows the steps as cards on a sheet, with lines for what builds on what.
- **Office** shows your agents at their desks while they work.
- **Decisions** shows who decided what, and why.
- **How it went**, on a finished job, shows the time, what it used, and what was sent back.

## Use it on your own project

The app begins with a small test project in `sandbox/hello-repo`. Press the name of the project at the
bottom of Tessera's sidebar for the other Git projects it finds on your computer, in folders such as `~/Projects`, `~/code` and
`~/Documents/GitHub`. Press one, and new chats work on it. A chat stays with the project it was begun in.

It lists your GitHub projects too, with a **Download** button, if you have GitHub's own tool: install it from
[cli.github.com](https://cli.github.com) and run `gh auth login` once.

For a project in another place, set `ACR_PROJECT_DIR` to the full path of its folder before you start:

```
# Windows (PowerShell)
$env:ACR_PROJECT_DIR = "C:\code\my-project"; npm start

# Mac or Linux
ACR_PROJECT_DIR=~/code/my-project npm start
```

The project must be a Git repository with at least one commit. The app checks the work with the `check` script in its
`package.json`. If there is none, the app adds a basic one, which reaches your project only with your final OK.
`starter-project/` has a small example.

## Good to know

- **It uses your own Claude or ChatGPT plan.** Every plan, step and review counts against your limits. The allowance
  limits in this app only watch Claude.
- **Your code goes to the company of the AI you use**: Anthropic for Claude, OpenAI for Codex, and
  for OpenCode the company of the model you chose.
- **The checks run code that the agents wrote**, on your computer and with your rights. Only use it for projects and
  goals you trust.
- **The links in the terminal hold a key to the app.** Do not share them. Every start makes new ones.
- **Never share the `data` folder.** It has your chats, and your Codex sign-in if you use Codex.
- **Closing the app stops the work.** It goes on when you start the app again. Where that may not be safe, it asks you.
- The app only listens on your own computer. It sends something to GitHub only when you press the button for it, and it
  first shows what goes where.
- **After an update**, an older version of the app cannot open your `data` folder any more. Keep a copy of the folder if
  you may want to go back.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Port 4317 is already in use" | The app may already be running in another terminal. Or set `ACR_PORT` to another number, such as 4318. |
| Claude cannot be used | Run `claude` in a terminal, sign in, and restart the app. Update it with `claude update`. |
| Codex cannot be used | See [CODEX.md](CODEX.md). It needs a sign-in of its own for this app. |
| "a "check" entry or "scripts" that are not usable" | Put a `check` script in the `package.json` of your project. |
| The preview speaks of a "server program" | Your app has a file called `app.js`, `main.js` or `server.js`. For a simple web page you can ignore this. |

For anything else, copy what the terminal says, **without the links**, and
[open an issue](https://github.com/TejasJ29/xilus-pre-alpha/issues). Leave out anything private: issues are public.
