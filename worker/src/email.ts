/**
 * Emails from Kerf: only the link to set a new password. Sent through Resend's API
 * when the RESEND_API_KEY secret and the EMAIL_FROM setting are both there; without
 * them Kerf sends no emails and passwords are reset with the recovery code instead.
 */
import type { Env } from './types';

export const emailOn = (env: Env) => !!env.RESEND_API_KEY && !!env.EMAIL_FROM;

export interface Email { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function resetEmail(link: string, name: string): Email {
  const hello = name ? `Hello ${name},` : 'Hello,';
  return {
    subject: 'Set a new Kerf password',
    text: `${hello}\n\nSomeone, hopefully you, asked to set a new password for your Kerf account. Open this link within an hour to choose one:\n\n${link}\n\nIf it was not you, ignore this email. Your password stays as it is.\n\nKerf\n`,
    html: `<!doctype html><html><body style="font-family: system-ui, sans-serif; color: #0b1d3a; line-height: 1.5; max-width: 520px; margin: 24px auto; padding: 0 16px">
<p>${esc(hello)}</p>
<p>Someone, hopefully you, asked to set a new password for your Kerf account. Open this link within an hour to choose one:</p>
<p><a href="${esc(link)}" style="display: inline-block; background: #1f5fd6; color: #fff; padding: 10px 18px; border-radius: 6px; text-decoration: none; font-weight: 600">Set a new password</a></p>
<p style="color: #4a5a75; font-size: 14px">Or copy this address into your browser:<br>${esc(link)}</p>
<p style="color: #4a5a75; font-size: 14px">If it was not you, ignore this email. Your password stays as it is.</p>
</body></html>`,
  };
}

/** Sends one email; true if the email service took it. */
export async function sendEmail(env: Env, to: string, mail: Email): Promise<boolean> {
  try {
    const res = await fetch(env.EMAIL_API || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject: mail.subject, text: mail.text, html: mail.html }),
    });
    if (!res.ok) console.error('email not sent', res.status, (await res.text().catch(() => '')).slice(0, 300));
    return res.ok;
  } catch (e) {
    console.error('email not sent', e);
    return false;
  }
}
