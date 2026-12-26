import { describe, expect, it } from "vitest";
import { validatePlan } from "../plan/validate-plan.ts";
import { readNote } from "../run/findings.ts";
import {
  clean,
  cleanDeep,
  holdsKey,
  holdsLikelySecret,
  isSecretName,
  MAX_ITEMS,
  redactSecrets,
  truncate,
} from "./redact.ts";

// Fake secrets are built from pieces so secret scanners do not flag them in the repo.
const join = (...parts: string[]) => parts.join("");

describe("redactSecrets", () => {
  const secrets: [string, string][] = [
    ["Anthropic key", "sk-ant-api03-abcDEF123456_-xyz"],
    ["OpenAI key", "sk-abcdefghijklmnopqrstuvwxyz123456"],
    ["GitHub ghp", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["GitHub gho", "gho_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["GitHub ghu", "ghu_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["GitHub ghs", "ghs_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["GitHub ghr", "ghr_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["GitHub fine-grained", "github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz"],
    ["AWS key id", "AKIAIOSFODNN7EXAMPLE"],
    // Built from pieces so secret scanners do not flag these fake values in the repo.
    ["Slack token", "xo" + "xb-1234567890-abcdefghij"],
    ["JWT", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTYifQ", "abcDEF123_-xyz"].join(".")],
  ];

  for (const [name, secret] of secrets) {
    it(`redacts ${name}`, () => {
      const out = redactSecrets(`before ${secret} after`);
      expect(out).toBe("before [REDACTED] after");
    });
  }

  it("redacts Bearer tokens but keeps the word", () => {
    expect(redactSecrets("Authorization: Bearer abc123def456ghi")).toBe("Authorization: Bearer [REDACTED]");
  });

  it("redacts PEM private key blocks", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\ndef\n-----END RSA PRIVATE KEY-----";
    expect(redactSecrets(`key:\n${pem}\nend`)).toBe("key:\n[REDACTED]\nend");
  });

  it("keeps the key name and hides the value in key-value pairs", () => {
    expect(redactSecrets("password=hunter2")).toBe("password=[REDACTED]");
    expect(redactSecrets("token: abc123")).toBe("token: [REDACTED]");
    expect(redactSecrets("API_KEY=xyz789 other=1")).toBe("API_KEY=[REDACTED] other=1");
    expect(redactSecrets("secret = 'my value'")).toBe("secret = [REDACTED]");
    expect(redactSecrets('{"api_key": "abc def"}')).toBe('{"api_key": [REDACTED]}');
  });

  it("finds secrets in JSON inside a string, in brackets, under short names and without a user", () => {
    expect(redactSecrets('{\\"password\\":\\"hunter2\\"}')).not.toContain("hunter2");
    expect(redactSecrets('{\\"a\\":1,\\"token\\": \\"hunter2\\", \\"b\\":2}')).toMatch(/"a.*REDACTED.*"b/);
    expect(redactSecrets('config["password"] = "hunter2"; go()')).toBe(
      'config["password"] = [REDACTED]; go()',
    );
    expect(redactSecrets('config[\\"password\\"] = \\"hunter2\\"')).not.toContain("hunter2");
    for (const name of ["DB_PASS", "SMTP_PASS", "MYSQL_PWD", "_auth"]) {
      expect(redactSecrets(`${name}=hunter2 x`)).toBe(`${name}=[REDACTED] x`);
    }
    expect(redactSecrets("redis://:hunter2@host/0")).toBe("redis://:[REDACTED]@host/0");
    for (const text of ["bypass=1", "compass: north", "two-pass: x", "list[0] = 5", "http://host:80/a@b"]) {
      expect(redactSecrets(text)).toBe(text);
    }
  });

  it("finds a secret that hidden characters split, and else leaves those characters alone", () => {
    const key = `sk-ant-${"a".repeat(20)}`;
    const split = `x ${key.slice(0, 9)}\u200b${key.slice(9)} y`;
    expect(redactSecrets(split)).toBe("x [REDACTED] y");
    expect(clean(`pass\u200dword=hunter2`)).toBe("password=[REDACTED]");
    const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
    expect(redactSecrets(family)).toBe(family);
  });

  it("holdsKey finds real keys and leaves ordinary sentences alone", () => {
    expect(holdsKey(`use ${"ghp" + "_"}${"a".repeat(36)} here`)).toBe(true);
    expect(holdsKey(`use sk-an\u200bt-${"a".repeat(20)}`)).toBe(true);
    for (const text of [
      "Login page. Password: at least 8 characters",
      "Send a Bearer authentication header",
    ]) {
      expect(holdsKey(text)).toBe(false);
    }
  });

  // Each case: input, expected output. Values are fake.
  const more: [string, string, string][] = [
    ["Stripe live key", `k ${join("sk_", "live_", "a1B2c3D4e5F6g7H8")} end`, "k [REDACTED] end"],
    ["Stripe test key", `k ${join("sk_", "test_", "a1B2c3D4e5F6g7H8")} end`, "k [REDACTED] end"],
    ["Stripe restricted key", `k ${join("rk_", "live_", "a1B2c3D4e5F6g7H8")} end`, "k [REDACTED] end"],
    ["Google API key", `k ${join("AI", "za", "Sy", "A".repeat(33))} end`, "k [REDACTED] end"],
    ["npm token", `k ${join("np", "m_", "a".repeat(36))} end`, "k [REDACTED] end"],
    ["GitLab token", `k ${join("gl", "pat-", "abcdefghij0123456789")} end`, "k [REDACTED] end"],
    ["AWS temporary key id", `k ${join("AS", "IA", "ABCDEFGHIJKLMNOP")} end`, "k [REDACTED] end"],
    ["AWS key id", `k ${join("AK", "IA", "ABCDEFGHIJKLMNOP")} end`, "k [REDACTED] end"],
    ["Slack app token", `k ${join("xa", "pp-", "1-A0B1C2-123-abcdef")} end`, "k [REDACTED] end"],
    ["Slack user token", `k ${join("xo", "xp-", "1234567890-abcdef")} end`, "k [REDACTED] end"],
    [
      "Slack webhook",
      `post to ${join("https://hooks.", "slack.com/services/", "T000/B000/abcdefXYZ")} now`,
      "post to [REDACTED] now",
    ],
    [
      "password in a URL",
      "postgres://admin:hunter2@db.example.com:5432/app",
      "postgres://admin:[REDACTED]@db.example.com:5432/app",
    ],
    ["Basic auth header", "Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [REDACTED]"],
    ["Bearer auth header", "Authorization: Bearer abc123def456", "Authorization: Bearer [REDACTED]"],
    [
      "Azure connection string",
      "DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=abc+/def==;EndpointSuffix=core",
      "DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=[REDACTED];EndpointSuffix=core",
    ],
    [
      "--password flag",
      "mysql --user root --password hunter2 db",
      "mysql --user root --password [REDACTED] db",
    ],
    ["--token flag", "gh auth --token 'abc def' --verbose", "gh auth --token [REDACTED] --verbose"],
    ["passphrase=", "passphrase=open-sesame next", "passphrase=[REDACTED] next"],
    ["pwd=", "pwd=1234;x=1", "pwd=[REDACTED];x=1"],
    ["password =>", "password => 'x y'", "password => [REDACTED]"],
    [
      "password: words to the end of the line",
      "password: correct horse battery\nnext",
      "password: [REDACTED]\nnext",
    ],
    ["*_PASSWORD env line", "DB_PASSWORD=s3cr3t", "DB_PASSWORD=[REDACTED]"],
  ];
  const again = (chars: string, count: number) => chars.repeat(count);
  more.push(
    ["Hugging Face token", `k ${join("hf", "_", again("aB3", 11))} end`, "k [REDACTED] end"],
    ["PyPI token", `k ${join("py", "pi-", again("aB3", 20))} end`, "k [REDACTED] end"],
    ["DigitalOcean token", `k ${join("dop", "_v1_", again("ab3d", 16))} end`, "k [REDACTED] end"],
    ["Shopify token", `k ${join("shp", "at_", again("ab3d", 8))} end`, "k [REDACTED] end"],
    ["SendGrid key", `k ${join("S", "G.", again("aB3", 7), ".", again("cD4", 14))} end`, "k [REDACTED] end"],
    ["Google secret", `k ${join("GOC", "SPX-", again("aB3", 9))} end`, "k [REDACTED] end"],
    ["Google token", `k ${join("ya", "29.", again("aB3", 12))} end`, "k [REDACTED] end"],
    [
      "the end of a private key",
      `key: ${again("MIIE", 20)}\nabcd\n${join("-----END RSA ", "PRIVATE KEY-----")}`,
      `key:[REDACTED]\n${join("-----END RSA ", "PRIVATE KEY-----")}`,
    ],
  );
  for (const [name, input, expected] of more) {
    it(`redacts ${name}`, () => {
      expect(redactSecrets(input)).toBe(expected);
    });
  }

  it("redacts PGP private key blocks", () => {
    const begin = join("-----BEGIN PGP ", "PRIVATE KEY BLOCK-----");
    const end = join("-----END PGP ", "PRIVATE KEY BLOCK-----");
    expect(redactSecrets(`a\n${begin}\nlQOYBF\nxyz\n${end}\nb`)).toBe("a\n[REDACTED]\nb");
    expect(redactSecrets(`a ${begin}\nno end line`)).toBe("a [REDACTED]");
  });

  it("does not swallow the next flag or non-secret flags", () => {
    expect(redactSecrets("run --token --verbose")).toBe("run --token --verbose");
    expect(redactSecrets("run --name bob --api-key k1 x")).toBe("run --name bob --api-key [REDACTED] x");
  });

  it("finishes in linear time on long runs that used to backtrack (ReDoS)", () => {
    for (const unit of ["password-", "eyJ-", "a.", "--x ", "token_", "token\\\\", "a://:"]) {
      const text = unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length)); // about 2 MB
      // The best of three: a busy computer slows single runs, a bad pattern slows all of them.
      const times = [1, 2, 3].map(() => {
        const began = performance.now();
        redactSecrets(text);
        return performance.now() - began;
      });
      // Roomy, for slow laptops (about 250 ms on an i3): backtracking on 2 MB takes minutes, not seconds.
      expect(Math.min(...times), unit).toBeLessThan(2000);
    }
  });

  it("leaves normal text untouched", () => {
    const text =
      "Read README.md, the sky is blue. Use a token-based design; skip tasks. C:\\Users\\x\\file.ts";
    expect(redactSecrets(text)).toBe(text);
  });
});

describe("truncate", () => {
  it("keeps short text", () => {
    expect(truncate("hello", 10)).toBe("hello");
  });
  it("cuts long text and says how much was removed", () => {
    expect(truncate("a".repeat(15), 10)).toBe("aaaaaaaaaa… [truncated 5 chars]");
  });
  it("defaults to 4000 characters", () => {
    expect(truncate("a".repeat(4001))).toContain("[truncated 1 chars]");
  });
});

describe("clean and cleanDeep", () => {
  it("redacts before truncating", () => {
    const out = clean(`${"x".repeat(8)} sk-ant-api03-abcdefghijkl`, 12);
    expect(out).not.toContain("sk-ant");
  });
  it("cleans strings nested in objects and arrays and keeps other values", () => {
    const out = cleanDeep({ a: ["token=abc", 5, null], b: { c: "ok", d: true } });
    expect(out).toEqual({ a: ["token=[REDACTED]", 5, null], b: { c: "ok", d: true } });
  });

  it("clean() is fast on 2 MB of input and still cuts it with the right count", () => {
    const text = "password-".repeat(233_017); // about 2 MB
    const began = performance.now();
    const out = clean(text);
    expect(performance.now() - began).toBeLessThan(200);
    expect(out).toContain(`[truncated ${text.length - 4000} chars]`);
  });

  it("clean() still hides a secret that crosses the length limit", () => {
    const out = clean(`${"x".repeat(3990)} ${join("sk-", "ant-", "api03-abcdefghijklmnop")}`);
    expect(out).not.toContain("api03");
  });

  it("hides the whole value of keys that name a secret, whatever the value is", () => {
    const out = cleanDeep({
      password: "hunter2",
      API_KEY: 12345,
      "x-api-key": "k",
      Authorization: "Basic abc",
      cookie: "a=b",
      DB_PASSWORD: "p",
      GITHUB_TOKEN: "t",
      client_secret: { nested: "s" },
      accessToken: "t",
      credentials: ["a"],
      nothing: null,
      token: null,
      input_tokens: 42,
      file_path: "src/a.ts",
    });
    expect(out).toEqual({
      password: "[REDACTED]",
      API_KEY: "[REDACTED]",
      "x-api-key": "[REDACTED]",
      Authorization: "[REDACTED]",
      cookie: "[REDACTED]",
      DB_PASSWORD: "[REDACTED]",
      GITHUB_TOKEN: "[REDACTED]",
      client_secret: "[REDACTED]",
      accessToken: "[REDACTED]",
      credentials: "[REDACTED]",
      nothing: null,
      token: null,
      input_tokens: 42, // usage counts stay readable
      file_path: "src/a.ts",
    });
  });

  it("cleans the keys themselves and cuts long ones", () => {
    const secretKey = join("sk-", "ant-", "api03-abcdefghijkl");
    const out = cleanDeep({ [secretKey]: 1, ["k".repeat(500)]: 2 }) as Record<string, unknown>;
    const keys = Object.keys(out);
    expect(keys[0]).toBe("[REDACTED]");
    expect(keys[1]?.startsWith("k".repeat(100) + "…")).toBe(true);
  });

  it("keeps at most 200 array items and 200 object keys, saying how many were left out", () => {
    const arr = cleanDeep(Array.from({ length: 250 }, (_, i) => i)) as unknown[];
    expect(arr).toHaveLength(MAX_ITEMS + 1);
    expect(arr.at(-1)).toBe("[50 more items]");
    const obj = cleanDeep(Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, i])));
    const keys = Object.keys(obj as object);
    expect(keys).toHaveLength(MAX_ITEMS + 1);
    expect((obj as Record<string, unknown>)["[more]"]).toBe("50 more keys");
  });

  it("isSecretName knows the secret names and leaves ordinary ones", () => {
    for (const name of ["password", "PASSWD", "pwd", "secret", "token", "apikey", "api_key", "x-api-key"]) {
      expect(isSecretName(name), name).toBe(true);
    }
    for (const name of ["passphrase", "credential", "private_key", "AWS_SECRET_ACCESS_KEY", "apiKey"]) {
      expect(isSecretName(name), name).toBe(true);
    }
    for (const name of ["input_tokens", "file_path", "content", "monkey", "tokens", "description"]) {
      expect(isSecretName(name), name).toBe(false);
    }
  });
});

describe("holdsLikelySecret", () => {
  const value = join("Zq81", "mXv7", "Lk20PsYt");

  it.each([
    "Password: at least 8 characters, one number",
    "Design tokens: background #0f172a, accent #38bdf8, radius 12px",
    "tokens: surface-900, gray-100, blue-500",
    "design-token: 1.5rem",
    "const STORAGE_KEY = 'todos';",
    'STORAGE_KEY = "todos-v1"',
    'Every button has data-key="7".',
    "const token = tokens[i++];",
    "<input name=password type=password required>",
    "apiKey: process.env.WEATHER_API_KEY",
    "Add .env.example with WEATHER_API_KEY=your-key-here",
    "Send a Bearer authentication header",
    "Header Authorization: Bearer <token>",
    "Password:\nfield2 is the email",
    "password_hash: sha256",
    "token_type: OAuth2, secret algorithm: HMAC-SHA256",
    "apiKey: process.env.KEY1",
    "password: req.body.password2",
    "DB_PASSWORD=$DB_PASS1",
    'token = "<token123>"',
    "token = getToken1(user)",
    "token = tokens2[0]",
    "password: hash_v2(input)",
    "password=required, password=string and password='placeholder'",
    "password: swordfish", // like "Password: required": a word alone could be anything
    "const password=userInput;",
    "password=value",
    "next-page?compass=northward",
    "**Password:** at least 8 characters",
    "Password: 8-character minimum",
    "password=8-20",
    "The password is checked by hash_v2(input).",
    "The password is sha256-hashed.",
    "The password is in config2.json",
    "Rename password to password2",
    "- `password`: string (min 8)",
    "password: 'Password'",
    "DB_PASSWORD=your-password-here",
    "tests: pass=1250 fail=3",
    "The accent token is color-primary-500.",
    "The API key is OPENWEATHER_V2_API_KEY.",
    "The access token is a JWT signed with RS256.",
    "The secret for step 2 is made in src/auth2.ts",
    "the token is https://example.com/v2/token",
    "http://localhost:3000/a@b",
    "redis://localhost:6379/0?x=a@b",
  ])("lets ordinary text pass %#", (text) => {
    expect(holdsLikelySecret(text)).toBe(false);
  });

  // What plans for a shop, a login, an API or a game say. Refused, the user would get no plan at all.
  it.each([
    "Login form: send the email and password to /api/v1/login.",
    "POST the refresh token to /api/v2/session/refresh every hour.",
    "Set the password to bcrypt12-hash",
    "password is at-least-8-characters",
    "password -> bcrypt12",
    "password is user.password1",
    "secret -> k8s-secret-1",
    // A web shop.
    "Checkout: send the payment token to /api/v1/orders/:id/pay2 and show the receipt.",
    "Send the card token to https://api.stripe.com/v1/payment_intents, never the card number.",
    "Pass the Stripe token to createCharge2 in src/server/pay.ts.",
    "The webhook secret is process.env.STRIPE_WEBHOOK_SECRET2.",
    "The webhook secret is read from config/stripe.v2.json.",
    "The API key is STRIPE_TEST_KEY_2 in .env.example.",
    "Cart token -> cart_token_v2 in localStorage.",
    "The cart token is stored under shop-cart-v3-token.",
    "The guest token is a 32-character random string.",
    "The discount token to checkout-step-2-form is optional.",
    // Log in.
    "Post the new password to /account/reset2 and show a success message.",
    "Reset form: post the token and password to ./api/v1/reset-password.",
    "Password is min-8-chars with one digit.",
    "Password is 8-to-64-characters long.",
    "The password is argon2id-hashed before it is saved.",
    "The password is scrypt-hashed with N16384.",
    "Password -> argon2id(password, salt16)",
    "password is req.body.newPassword2",
    "The password is form.password2.value in the browser.",
    "password: at-least-8-characters",
    "password: minLength8",
    "password: min8chars",
    "Compare the password to user.passwordHash2.",
    "The password is never sent to auth2.example.com.",
    "Forward the password to auth-service-2.",
    "Send the password to localhost:3000/login.",
    "Send the password to http://localhost:3000/login2.",
    "Rename the password to password_v2 in the form.",
    "The reset token is valid-for-15-minutes.",
    "The refresh token is rotated every 15minutes.",
    "The session token is saved as __Host-session-v2.",
    "The access token to localStorage.auth_token_v1 only.",
    "The JWT secret is jwt-secret-v2 in the vault.",
    "The signing key is an es256-private-key.",
    "The OAuth2 token is sent to /oauth2/v2.0/token.",
    "secret is /run/secrets/db_password_1",
    "The secret is ~/.config/app2/secret.txt",
    "Add the password to config/users2.yaml",
    "Write the password to schema_v2.sql.",
    // An API.
    "Every request sends the API key to /v1/weather?city=Rome.",
    "API key -> x-api-key-v2 header",
    "The API key is api-key-1 in the test fixtures.",
    "The token is uuid4-string",
    "The token is a sha256-hex-digest of the id.",
    "The token is 64-hex-characters.",
    "The token is base64url-encoded, 32 bytes.",
    "Return the token to client2 and end the request.",
    "The token is req.headers.authorization2",
    "secret -> k8s-secret-1 in namespace shop-v2",
    "The encryption key is aes-256-gcm, from KMS.",
    "The access key is s3-access-key-2 in the settings.",
    // A game.
    "The bonus token is worth-500-points.",
    "The secret level is unlocked with the token to level10-door.",
    "Each token is 32x32-pixels, drawn on the canvas.",
    "Player 2 moves the token to square-b7-corner.",
    "The gold token is token-gold-64px.png",
    "The secret door is door3 and needs a key to room12.",
    "The access key is alt+shift+1 for the menu.",
    "secret passcode is 4-digit-number",
    "The passcode is a 6digit-code.",
    "Send the user name and password to localhost:3000/login.",
    "Bind the token to user_id_42 and the shop to region-eu-1.",
    "Map the token to player-2-avatar.",
  ])("lets a sentence of a plan pass: %s", (text) => {
    expect(holdsLikelySecret(text)).toBe(false);
    const task = { id: "t1", goal: text, allowed_files: ["src/a.ts"], acceptance_test: text };
    const more = {
      dependencies: [],
      role: "builder",
      assigned_agent: "claude-haiku",
      assignment_reason: "x",
    };
    const rules = { roles: ["builder"], agents: ["claude-haiku"] };
    expect(validatePlan({ tasks: [{ ...task, ...more }] }, rules)).toMatchObject({ ok: true });
    expect(readNote(text, { mayBeEmpty: false })).toMatchObject({ ok: true });
  });

  it.each([
    `API_KEY=${value}`,
    `{"apiKey":"${value}"}`,
    `DB_PASSWORD=${value}`,
    `ENCRYPTION_KEY=${value}`,
    `The password: ${value}.`,
    `node app.js --token ${value}`,
    `mysql --password '${value}'`,
    `postgres://admin:${join("kes", "trel")}@db.internal:5432/app`,
    `Authorization: Bearer ${value}`,
    `curl -H 'Bearer ${value}'`,
    `Authorization: Basic ${join("YWRtaW46a2Vz", "dHJlbA==")}`,
    `AccountName=a;AccountKey=${value};x`,
    `password: set DB_PASSWORD=${value}`,
    "password: hunter2(prod)",
    "password: 'hun(ter2x'",
    "password=swordfish",
    "DB_PASSWORD='swordfish'",
    "Log in with --password=swordfish.",
    "https://example.com/login?password=swordfish&x=1",
    join("sk-", "ant-", "api03-", "abcdefghijklmnop"),
    join("sk-", "abcdefghijklmnopqrstuvwxyz"), // no digit, but a key shape
    join("sk-", "ant-", "api03-\u200babcdefghijklmnop"),
    `pass\u200dword=${value}`,
    join("x\u200b", "gh", "p_", "a1B2".repeat(9)),
    // How agents write it in a message.
    "**Password:** hunter2",
    "- **password**: `hunter2`",
    "`DB_PASSWORD`: `hunter2`",
    "The password is hunter2.",
    "The password for the test database is: hunter2",
    "password (admin): hunter2",
    "Set the password to hunter2",
    "Password:\nhunter2\nDone",
    // Only what is sent somewhere is followed by a place, and only a name is made of words.
    "Send a mail and set the password to hunter2",
    "Write a seed script; the admin password to hunter2",
    "The password is correct-horse-battery-9staple",
    "The password is max2024!",
    "password -> letmein-2024",
    "The secret is ab12-cd34-ef56-gh78",
    `The token is /${value}`,
    `secret -> live-${value.slice(0, 8)}`,
    `JWT_SECRET=${join("my-dev-", "secret-42")}`,
    `API key: ${value}`,
    `The access token is ${value}.`,
    // Short, or without a letter or a digit, but written as a setting.
    "password=1234",
    "DB_PASSWORD=p4ss",
    "password: 12345678",
    "password=correct-horse-battery",
    "JWT_SECRET=swordfishes",
    '{"password": "swordfish"}',
    '{\\"dbPassword\\":\\"swordfish\\"}',
    `postgres://admin:${join("kes", "@", "trel")}@db/app`,
    `mysql://admin:${join("kes", "/", "trel")}@db/app`,
    "Server=db;User Id=sa;Pwd=swordfish;",
    join("gh", "p_", "a1B2".repeat(4), "\u001b[31m", "a1B2".repeat(5)), // split by a colour
  ])("finds a made-up secret %#", (text) => {
    expect(holdsLikelySecret(text)).toBe(true);
  });

  it("finds everything holdsKey finds", () => {
    const keys = [
      join("sk_", "live_", "abcdefghijklmnop"),
      join("AK", "IA", "ABCDEFGHIJKLMNOP"),
      join("gl", "pat-", "abcdefghijklmnopqrst"),
      join("-----BEGIN RSA ", "PRIVATE KEY-----"),
    ];
    for (const key of keys) {
      expect(holdsKey(key), key).toBe(true);
      expect(holdsLikelySecret(key), key).toBe(true);
    }
  });

  it("does not find anything in a text that was cleaned already", () => {
    const texts = [
      `password: ${value}`,
      "password=swordfish x",
      `AccountName=a;AccountKey=${value};x`,
      `postgres://admin:${value}@db.internal/app`,
      `Authorization: Bearer ${value}`,
      `Authorization: Basic ${value}`,
    ];
    texts.push(`The password is ${value}.`, `**API key**: ${value}`, `postgres://admin:a/b@${value}@db/app`);
    for (const text of texts) {
      const cleaned = redactSecrets(text);
      expect(holdsLikelySecret(cleaned), text).toBe(false);
      expect(cleaned).toContain("[REDACTED]");
      expect(cleaned).not.toContain(value.slice(0, 8));
    }
  });

  it("leaves the event log as strict as before", () => {
    expect(redactSecrets("STORAGE_KEY = 'todos'")).toBe("STORAGE_KEY = [REDACTED]");
  });

  it("stays quick on the longest goal, whatever it repeats", () => {
    const units = ["password: ", "password=.", "--token a ", "a://:", "token_", "Bearer a"];
    units.push("password is ", "password for a ", "password:\n", "token is a1", "postgres://a:b/");
    units.push("send password to a1", "password is a.", "token is a1-", "password is at-");
    units.push("password=a", "password=body.a.", "_password=", "token: a1(");
    const started = Date.now();
    for (const unit of units) holdsLikelySecret(unit.repeat(8000).slice(0, 8000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
