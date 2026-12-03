import Anthropic from '@anthropic-ai/sdk';

export const CONSOLE_KEYS_URL = 'https://platform.claude.com/settings/keys';
export const CONSOLE_BILLING_URL = 'https://platform.claude.com/settings/billing';

export type KeyCheck =
  | { ok: true; message: string }
  | { ok: false; message: string };

/** A quick look at the text before any request: catches pasting the wrong thing. */
export function keyFormatProblem(key: string): string | null {
  const k = key.trim();
  if (!k) return 'Paste your key first.';
  if (/\s/.test(k)) return 'The key has spaces or line breaks in it. Copy it again from the Claude Console.';
  if (!k.startsWith('sk-ant-')) return 'Anthropic API keys start with sk-ant-. Check that you copied the whole key.';
  if (k.length < 40) return 'That key looks too short. Copy it again from the Claude Console.';
  return null;
}

/**
 * Checks a key against the Anthropic API by looking up the chosen model. This
 * request is free; it confirms the key is valid and can use the model.
 */
export async function testKey(key: string, model: string, label: string): Promise<KeyCheck> {
  const problem = keyFormatProblem(key);
  if (problem) return { ok: false, message: problem };
  const client = new Anthropic({ apiKey: key.trim(), dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 20000 });
  try {
    await client.models.retrieve(model);
    return { ok: true, message: `Key works. ${label} is ready.` };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) {
      return { ok: false, message: 'Anthropic did not accept this key. It may have been deleted or mistyped; create a new one in the Claude Console.' };
    }
    if (e instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, message: 'This key is not allowed to use the API. Check the key\'s workspace in the Claude Console.' };
    }
    if (e instanceof Anthropic.NotFoundError) {
      return { ok: false, message: `The key works, but it cannot use ${label}. Choose another model in Settings.` };
    }
    if (e instanceof Anthropic.RateLimitError) {
      return { ok: true, message: 'Key accepted. It is rate limited right now, so wait a minute before asking.' };
    }
    if (e instanceof Anthropic.APIConnectionError) {
      return { ok: false, message: 'Could not reach Anthropic. Check your internet connection, or whether a firewall blocks api.anthropic.com.' };
    }
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
