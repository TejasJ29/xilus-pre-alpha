import { expect, it } from "vitest";
import { isSecretFile } from "./secret-files.ts";

it.each([
  ...[".env", "web/.env.local", "prod.env", ".ENV", ".envrc", ".env/prod.json"],
  ...["deploy.pem", "certs/server.KEY", "release.keystore", "id_rsa", "keys/id_ed25519"],
  ...[".npmrc", "home/_netrc", ".git-credentials", ".ssh/config", "x/.aws/config"],
  ...["credentials.json", "config/service-account.json", "my passwords.txt", "api_key.yaml", "credentials"],
  ...["credentials.json.bak", "secrets/production.yml", ".secrets/prod.toml"],
])("%s is not for everybody", (path) => {
  expect(isSecretFile(path)).toBe(true);
});

// Code that is about passwords holds none, and people do want to talk about it.
it.each([
  ...["package.json", "README.md", "Dockerfile", ".gitignore", ".env.example", "environment.ts"],
  ...["src/password.js", "src/token.ts", "PasswordForm.tsx", "secrets/index.ts", "id_rsa.pub"],
  ...["secret-santa/readme.md", "keyboard.json", "locales/en.json"],
])("%s is an ordinary file", (path) => {
  expect(isSecretFile(path)).toBe(false);
});
