import { createRoot } from "react-dom/client";
import { loadToken } from "../token.ts";
import { App, Message } from "./App.tsx";
import { createStudio } from "./studio.ts";
import "./studio.css";

const mount = document.getElementById("studio");
const token = loadToken();
if (mount) {
  const root = createRoot(mount);
  if (token === null) {
    root.render(
      <div className="page">
        <Message
          title="Use the link"
          text="Open this page with the link that the app printed in the terminal. The link proves that it is you."
        />
      </div>,
    );
  } else {
    const studio = createStudio(token);
    studio.start();
    root.render(<App studio={studio} token={token} />);
  }
}
