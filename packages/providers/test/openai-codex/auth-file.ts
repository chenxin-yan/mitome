import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** A Codex sign-in as a test writes it: its access token expires at `expires`. */
export const credential = (
  access = "synthetic-access",
  refresh = "synthetic-refresh",
  expires = Date.now() + 3_600_000,
) => ({
  access: `${access}.${Buffer.from(JSON.stringify({ exp: Math.floor(expires / 1000) })).toString("base64url")}.signature`,
  refresh,
  accountId: "synthetic-account",
});

/** Writes `value` to `file` in the shape `codex login` writes `auth.json`. */
export const writeAuthFile = async (file: string, value: ReturnType<typeof credential>) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(
    file,
    `${JSON.stringify({
      auth_mode: "chatgpt",
      OPENAI_API_KEY: null,
      tokens: {
        id_token: "synthetic-id",
        access_token: value.access,
        refresh_token: value.refresh,
        account_id: value.accountId,
      },
      last_refresh: new Date().toISOString(),
    })}\n`,
    { mode: 0o600 },
  );
};
