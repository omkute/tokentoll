import nodemailer from "nodemailer";
import type { GatewayConfig } from "../config.js";
import type { GatewayStore } from "../db/client.js";
import type { InviteDeliveryStatus } from "../db/types.js";
import { decryptSecret } from "../security/crypto.js";

export interface SendInviteResult {
  readonly deliveryStatus: InviteDeliveryStatus;
  readonly note: string;
}

export async function sendInviteEmail(input: {
  readonly config: GatewayConfig;
  readonly store: GatewayStore;
  readonly toEmail: string;
  readonly toName: string;
  readonly roleName: string;
  readonly inviteUrl: string;
}): Promise<SendInviteResult> {
  const dbSmtp = await input.store.getSmtpSettings();
  const smtp = dbSmtp?.host
    ? {
        host: dbSmtp.host,
        port: dbSmtp.port,
        secure: dbSmtp.secure,
        user: dbSmtp.user,
        pass: dbSmtp.encryptedPass
          ? decryptSecret(
              dbSmtp.encryptedPass,
              input.config.masterEncryptionKey,
            )
          : "",
        from: dbSmtp.from,
      }
    : input.config.smtp;

  if (!smtp || !smtp.host) {
    return {
      deliveryStatus: "dev_outbox",
      note: "SMTP not configured — saved to Dev Outbox for copyable onboarding link.",
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
    });

    await transporter.sendMail({
      from: smtp.from,
      to: input.toEmail,
      subject: "You're invited to TokenToll Enterprise AI Gateway",
      text: `Hi ${input.toName},\n\nYou have been invited as "${input.roleName}". Accept your invite and claim your Virtual API Key here:\n${input.inviteUrl}\n`,
      html: `<p>Hi <strong>${escapeHtml(input.toName)}</strong>,</p>
<p>You have been invited to <strong>TokenToll Enterprise AI Gateway</strong> with role <code>${escapeHtml(input.roleName)}</code>.</p>
<p><a href="${escapeHtml(input.inviteUrl)}">Accept Invite &amp; Activate Account</a></p>
<p>Or paste this link in your browser: <code>${escapeHtml(input.inviteUrl)}</code></p>`,
    });

    return {
      deliveryStatus: "sent_smtp",
      note: `Sent via SMTP (${smtp.host})`,
    };
  } catch (error) {
    return {
      deliveryStatus: "dev_outbox",
      note: `SMTP failed (${error instanceof Error ? error.message : "unknown"}) — fallback saved to Dev Outbox.`,
    };
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
