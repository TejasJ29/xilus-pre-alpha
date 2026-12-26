// What Home shows for each template: icon, hint and example goals. The server decides which exist.
export const TEMPLATE_LOOKS = [
  {
    id: "web-dev",
    label: "Web dev",
    icon: "globe",
    shortDesc: "Websites and web apps",
    placeholder:
      "Say what you want in your own words. Example: A website for my bakery with a menu, opening hours and a contact form.",
    starters: [
      "Build a to-do list where I can add, tick and delete items",
      "Make a one-page website for a small bakery",
      "Build a quiz game with ten questions and a score",
    ],
  },
  {
    id: "data-science",
    label: "Data science",
    icon: "bar-chart-3",
    shortDesc: "Charts, tables and answers from your data",
    placeholder:
      "Say what you want to find out. Example: Read my sales file and show which products sell best each month.",
    starters: [
      "Turn a sales table into a chart for each month",
      "Find mistakes and missing values in a table",
      "Compare this year's numbers with last year's",
    ],
  },
  {
    id: "security-tool",
    label: "Security tool",
    icon: "shield",
    shortDesc: "Tools that help keep things safe",
    placeholder:
      "Say what you want to protect or check. Example: A tool that tells me how strong a password is.",
    starters: [
      "Build a password strength checker",
      "Check a folder for files that hold passwords",
      "Make a list of what is unsafe in this project",
    ],
  },
  {
    id: "mobile",
    label: "Mobile",
    icon: "smartphone",
    shortDesc: "Apps for phones",
    placeholder:
      "Say what the app should do. Example: An app where I note what I drink and see my total for the day.",
    starters: [
      "Build a simple habit tracker",
      "Make a shopping list that works without internet",
      "Build an app that splits a restaurant bill",
    ],
  },
  {
    id: "custom",
    label: "Custom",
    icon: "wrench",
    shortDesc: "Anything else",
    placeholder: "Say what you want, in your own words. The Lead will ask about the rest.",
    starters: [
      "Explain this project and improve its README",
      "Find and fix a bug I describe",
      "Build a small tool that renames many files at once",
    ],
  },
  {
    id: "just-chat",
    label: "Just chat",
    icon: "message-square",
    shortDesc: "Talk first, build nothing",
    placeholder: "Ask anything...",
    starters: [
      "Help me choose between two ideas",
      "Explain what a database is",
      "Help me describe my project",
    ],
  },
];
