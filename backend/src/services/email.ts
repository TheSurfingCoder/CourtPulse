import { Resend } from 'resend';
import { TransientException } from '../exceptions';

const resendApiKey = process.env.RESEND_API_KEY;
const fromEmail = process.env.FROM_EMAIL || 'CourtPulse <onboarding@resend.dev>';

const resend = resendApiKey ? new Resend(resendApiKey) : null;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Send magic link email. Uses Resend when RESEND_API_KEY is set.
 * In dev without the key, the caller should log the link instead.
 */
export async function sendMagicLinkEmail(to: string, verifyUrl: string): Promise<{ ok: boolean; error?: string }> {
  if (!resend) {
    return { ok: false, error: 'RESEND_API_KEY not configured' };
  }

  const { error } = await resend.emails.send({
    from: fromEmail,
    to: [to],
    subject: 'Sign in to CourtPulse',
    html: `
      <p>Click the link below to sign in to CourtPulse. This link expires in 15 minutes.</p>
      <p><a href="${verifyUrl}">${verifyUrl}</a></p>
      <p>If you didn't request this, you can ignore this email.</p>
    `
  });

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

const ADMIN_EMAIL = 'matthewmctighe1@gmail.com';

export async function sendDeletionRequestEmail(params: {
  courtId: number;
  courtName: string;
  requesterEmail: string;
  reason: string | null;
}): Promise<void> {
  const { courtId, courtName, requesterEmail, reason } = params;

  if (!resend) {
    throw new TransientException('Email service is not configured');
  }

  const safeCourtName = escapeHtml(courtName);
  const safeRequesterEmail = escapeHtml(requesterEmail);
  const safeReason = reason ? escapeHtml(reason) : 'No reason provided';

  const { error } = await resend.emails.send({
    from: fromEmail,
    to: [ADMIN_EMAIL],
    subject: `Court deletion request: ${courtName}`,
    html: `
      <p><strong>${safeRequesterEmail}</strong> has requested that the following court be deleted:</p>
      <ul>
        <li><strong>Court:</strong> ${safeCourtName} (ID: ${courtId})</li>
        <li><strong>Reason:</strong> ${safeReason}</li>
        <li><strong>Requested by:</strong> ${safeRequesterEmail}</li>
      </ul>
      <p>Log in to CourtPulse as admin to delete this court.</p>
    `,
  });

  if (error) {
    throw new TransientException(`Failed to send deletion request email: ${error.message}`);
  }
}
