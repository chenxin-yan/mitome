/** A ChatGPT sign-in as the Provider uses it: access and refresh tokens, expiry and account id. */
export interface OAuthCredential {
  readonly type: "oauth";
  readonly access: string;
  readonly refresh: string;
  readonly expires: number;
  readonly accountId: string;
}

export interface CodexOptions {
  /** The ChatGPT sign-in, by OpenAI's own `codex login`. */
  readonly oauth?: {
    /**
     * The Codex home directory Mitome signs in to, and whose `auth.json` it reads and refreshes:
     * absolute, or starting with `~/` for the home directory. By default `codex` in Mitome's state
     * directory, reserved for Mitome. Not `~/.codex`: Codex refreshes that sign-in itself, and two
     * writers of one refresh token sign each other out.
     */
    readonly home?: string;
  };
  /** Unofficial ChatGPT backend root; injectable for controlled transport fixtures. */
  readonly baseUrl?: string;
  /** OAuth token endpoint; injectable for controlled refresh fixtures. */
  readonly tokenUrl?: string;
}
