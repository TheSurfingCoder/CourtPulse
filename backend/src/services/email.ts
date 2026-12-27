import { Resend } from 'resend';
import * as Sentry from '@sentry/node';
import { AppException, TransientException } from '../exceptions';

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

function deletionEmailFailure(): never {
  throw new TransientException('Could not send deletion request. Please try again later.');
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

function adminNotificationEmail(): string {
  const email = process.env.ADMIN_NOTIFICATION_EMAIL?.trim();
  if (!email) {
    Sentry.getCurrentScope().setContext('email_config', {
      missing: 'ADMIN_NOTIFICATION_EMAIL'
    });
    throw new AppException('Could not send deletion request. Please try again later.', 500, 'EMAIL_NOT_CONFIGURED');
  }
  return email;
}

export async function sendDeletionRequestEmail(params: {
  courtId: number;
  courtName: string;
  requesterEmail: string;
  reason: string | null;
}): Promise<void> {
  const { courtId, courtName, requesterEmail, reason } = params;

  if (!resend) {
    Sentry.getCurrentScope().setContext('email_config', {
      missing: 'RESEND_API_KEY'
    });
    throw new AppException('Could not send deletion request. Please try again later.', 500, 'EMAIL_NOT_CONFIGURED');
  }

  const adminEmail = adminNotificationEmail();
  const safeCourtName = escapeHtml(courtName);
  const safeRequesterEmail = escapeHtml(requesterEmail);
  const safeReason = reason ? escapeHtml(reason) : 'No reason provided';

  const { error } = await resend.emails.send({
    from: fromEmail,
    to: [adminEmail],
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
    Sentry.getCurrentScope().setContext('resend', { message: error.message });
    deletionEmailFailure();
  }
}
