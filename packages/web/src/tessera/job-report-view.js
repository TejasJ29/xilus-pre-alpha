// The window "How it went": the report about one job. The words are in job-report.ts.
import { escapeHtml } from "./design.js";
import { heading, say } from "./panel-parts.js";
import { factsOf, stepRows, workerRows } from "./job-report.ts";

const factHtml = ({ name, text, more }) =>
  `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(text)}${more === null ? "" : `<span>${escapeHtml(more)}</span>`}</dd></div>`;

// How much of all written tokens were its own: a number, and a line that is as long.
const shareHtml = (share) =>
  share === null
    ? ""
    : `<span class="report-share"><span class="report-bar"><span data-style="width:${share}%"></span></span>${share}%</span>`;

const rowHtml = ({ key, name, about, time, share }) =>
  `<li data-key="${escapeHtml(key)}"><p><strong>${escapeHtml(name)}</strong><span>${escapeHtml(about)}</span></p><span class="report-time">${escapeHtml(time)}</span>${shareHtml(share)}</li>`;

const rowsHtml = (title, rows) =>
  rows.length === 0 ? "" : `${heading(title)}<ol class="report-rows">${rows.map(rowHtml).join("")}</ol>`;

// Exported for its test.
export const reportHtml = (report) => `
  <dl class="report-facts">${factsOf(report).map(factHtml).join("")}</dl>
  ${rowsHtml("Steps", stepRows(report))}
  ${rowsHtml("Who did how much", workerRows(report))}
  ${report.tokens.written === 0 ? "" : '<p class="report-note">A bar shows the share of all tokens that were written for it</p>'}`;

export function createReport({ api, openWindow, redrawWindow, current }) {
  async function open({ dataset: { id, title } }) {
    openWindow({ kind: "report", planId: id, title, report: null, loadProblem: null });
    const panel = current();
    const reply = await api.get(`/api/plans/${id}/report`);
    if (current() !== panel) return; // closed meanwhile
    if (reply.ok) panel.report = reply.data;
    else panel.loadProblem = reply.error;
    redrawWindow();
  }

  return {
    windowOf({ title, report, loadProblem }) {
      const shown = (body) => ({ title: `How “${title}” went`, body, note: "", buttons: "" });
      if (loadProblem !== null) return shown(`<p class="note note-bad">${escapeHtml(loadProblem)}</p>`);
      return shown(report === null ? say("Loading") : reportHtml(report));
    },
    actions: [["open-report", (el) => void open(el)]],
    open,
  };
}
