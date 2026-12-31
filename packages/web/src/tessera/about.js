// Settings > About: where the user's things are, and what is new. Plain text only, nothing from the server.
import { settingRow } from "./panel-parts.js";

// The newest first. One line each, and only what the user can see.
const NEWS = [
  [
    "How a job went",
    "When a job is over, press “How it went”: the time, what it used, and who was sent back.",
  ],
  [
    "See what an agent did",
    "Open a step and press “Everything its agent did”. It goes on while the agent works.",
  ],
  ["Your own teams", "The team you put together is there again the next time."],
  ["Commands and files while you write", "Type / for commands and @ for the files of your project."],
  ["Decisions", "Read who decided what, when and why. It is in the sidebar, or press Alt and D."],
  [
    "The office",
    "Watch everybody at work in one room, and ask the Lead from there. It is in the sidebar, or press Alt and O.",
  ],
  ["A light look", "Dark, light, or like your computer. Choose it in Settings, under General."],
  [
    "Agents of different companies at the same time",
    "When one company's agents are busy, another one takes the next step, if you switched it on.",
  ],
  ["Work goes on after a restart", "Steps that were cut off by closing the app are picked up again."],
  ["GitHub", "Send a finished plan to GitHub as a pull request, when you ask for it."],
];

export const aboutHtml = () => `
  <p class="say">Tessera runs on your computer. Your chats, plans and settings stay in the app's own folder. There is no account, and the app does not collect anything about you.</p>
  <p class="say is-soft">The AIs you switched on do get what they need for their work: your messages and the files of the project.</p>
  <h3 class="key-title">New</h3>
  <dl class="about-news">${NEWS.map(([title, text]) => `<div><dt>${title}</dt><dd>${text}</dd></div>`).join("")}</dl>
  ${settingRow(
    "The welcome",
    "The three pages from the first start.",
    '<button type="button" data-action="open-welcome" class="btn btn-sm">Show it again</button>',
  )}`;
