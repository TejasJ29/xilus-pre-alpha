// Which files usually hold passwords or keys, told by their name alone. What is really in a file is looked
// at by gate/secret-scan.ts.
import { isSecretName } from "./runner/redact.ts";

// An example file is meant to be read.
export function isEnvFile(name: string): boolean {
  const lower = name.toLowerCase();
  return /\.env(?:\.|$)/.test(lower) && !lower.endsWith(".env.example");
}

// Written with any separator between the words: service-account.json, client_secret_1.json.
const SECRET_WORDS = /secret|credential|password|passwd|private[-_. ]?key|service[-_. ]?account/i;
export const namesSecret = (stem: string): boolean => SECRET_WORDS.test(stem) || isSecretName(stem);

const KEY_FILE = /\.(?:pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk)$|^id_(?:rsa|dsa|ecdsa|ed25519)$/i;
// Where programs keep the password they sign in with.
const SIGN_IN_FILE = /^(?:\.npmrc|[._]netrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|\.envrc)$/i;
const KEY_FOLDER = /^\.(?:ssh|aws|gnupg)$/i;
const SECRET_FOLDER = /^\.?(?:secret|credential)s?$/i;
// Only in a file that holds data a name such as "password" counts: password.js is normally the code of a
// form. A file without an ending counts as data too.
const DATA_ENDING =
  /^(?:|json|jsonc|json5|webmanifest|txt|csv|tsv|xml|md|ya?ml|toml|ini|cfg|conf|config|properties|tfvars|plist|bak|old|orig)$/i;

// `path` has "/" between its folders, as git writes it.
export function isSecretFile(path: string): boolean {
  const folders = path.split("/");
  const name = folders.pop()!;
  if (folders.some((folder) => KEY_FOLDER.test(folder) || isEnvFile(folder))) return true;
  if (isEnvFile(name) || KEY_FILE.test(name) || SIGN_IN_FILE.test(name)) return true;
  const dot = name.lastIndexOf(".");
  const [stem, ending] = dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot + 1)];
  return DATA_ENDING.test(ending) && (namesSecret(stem) || folders.some((f) => SECRET_FOLDER.test(f)));
}
