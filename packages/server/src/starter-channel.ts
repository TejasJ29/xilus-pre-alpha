// The app's side of the message channel to the program that starts the stable version
// (scripts/stable-run.mjs). It can only ask the app to stop. The app started in any other way has no
// channel, and then nothing here does anything. No route and no agent can reach it.
import { EventEmitter } from "node:events";

// Tells the starter: not this version is at fault, but a setting, the port or another copy.
export const NOT_THE_VERSION = 78;
export const settingsExitCode = () => (process.connected ? NOT_THE_VERSION : 1);

const LOOK_AGAIN_MS = 500;

// The part of `process` that is used; tests pass their own.
export type Channel = Pick<EventEmitter, "on"> & Pick<NodeJS.Process, "send">;

export type AppControl = {
  running: () => string[]; // what is running now, such as "2 tasks"; empty when idle
  shutDown: () => void; // must refuse new work at once, before its first wait
};

// Call it once the app is ready for work. `port` is where it listens; the token is never sent.
export function answerStarter(app: AppControl, port: number, channel: Channel = process): void {
  if (channel.send === undefined) return;
  let waiting: NodeJS.Timeout | undefined;
  // The callback also keeps a failed send from ending the app without an orderly stop.
  const tell = (message: object) =>
    channel.send?.(message, undefined, undefined, (err) => {
      if (err !== null) app.shutDown(); // the starter is gone
    });

  const stay = () => {
    clearInterval(waiting);
    waiting = undefined;
  };
  // Looking and stopping happen in one go, so nothing can start in between.
  const stopIfIdle = (): boolean => {
    if (app.running().length > 0) return false;
    stay();
    app.shutDown();
    return true;
  };

  channel.on("message", (message: unknown) => {
    const { type, when } = (message ?? {}) as { type?: unknown; when?: unknown };
    if (type === "stay") stay();
    if (type !== "stop") return;
    if (when === "now") {
      stay();
      app.shutDown();
    } else if (when === "idle" && waiting === undefined && !stopIfIdle()) {
      tell({ type: "waiting", for: app.running().join(", ") });
      waiting = setInterval(stopIfIdle, LOOK_AGAIN_MS);
    }
  });
  // The starter is gone, so nobody could stop this app any more.
  channel.on("disconnect", app.shutDown);
  tell({ type: "ready", port });
}
