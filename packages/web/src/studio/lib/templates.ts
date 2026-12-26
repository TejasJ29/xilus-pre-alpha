// What Home says about each template. The server decides which templates exist; one this page has no words
// for is shown with the server's own.
import type { TemplateInfo } from "../../tessera/team/team.ts";

export type TemplateWords = { id: string; name: string; hint: string; examples: string[] };

const WORDS: TemplateWords[] = [
  {
    id: "web-dev",
    name: "Website or web app",
    hint: "A website for my bakery with a menu, opening hours and a contact form.",
    examples: [
      "A to-do list where I can add, tick and delete things",
      "A one-page website for a small bakery",
      "A quiz with ten questions and a score",
    ],
  },
  {
    id: "data-science",
    name: "Data and charts",
    hint: "Read my sales file and show which products sell best each month.",
    examples: [
      "Turn a table of sales into a chart for each month",
      "Find mistakes and missing values in a table",
      "Compare this year's numbers with last year's",
    ],
  },
  {
    id: "security-tool",
    name: "Security tool",
    hint: "A tool that tells me how strong a password is.",
    examples: [
      "A password strength checker",
      "Check a folder for files that hold passwords",
      "List what is unsafe in this project",
    ],
  },
  {
    id: "mobile",
    name: "Phone app",
    hint: "An app where I note what I drink and see my total for the day.",
    examples: [
      "A simple habit tracker",
      "A shopping list that works without internet",
      "An app that splits a restaurant bill",
    ],
  },
  {
    id: "custom",
    name: "Something else",
    hint: "Find out why my page is slow and make it faster.",
    examples: [
      "Explain this project and improve its README",
      "Find and fix a bug that I describe",
      "A small tool that renames many files at once",
    ],
  },
  {
    id: "just-chat",
    name: "Just talk",
    hint: "Ask anything. It cannot see your project and builds nothing.",
    examples: [
      "Help me choose between two ideas",
      "Explain what a database is",
      "Help me describe my project",
    ],
  },
];

export const wordsFor = (template: Pick<TemplateInfo, "id" | "name" | "description">): TemplateWords =>
  WORDS.find(({ id }) => id === template.id) ?? {
    ...{ id: template.id, name: template.name, hint: template.description, examples: [] },
  };
