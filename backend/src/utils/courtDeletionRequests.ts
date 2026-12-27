import pool from '../../config/database';
import { CourtNotFoundException, DuplicateDeletionRequestException } from '../exceptions';
import { sendDeletionRequestEmail } from '../services/email';

export async function submitDeletionRequest(params: {
  courtId: number;
  userId: string;
  courtName: string;
  requesterEmail: string;
  reason: string | null;
}): Promise<void> {
  const client = await pool.connect();
  let requestId: number | null = null;
  let shouldEmail = false;

  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT id FROM courts WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [params.courtId]
    );
    if (locked.rows.length === 0) {
      throw new CourtNotFoundException(params.courtId);
    }

    try {
      const inserted = await client.query(
        `
        INSERT INTO court_deletion_requests (court_id, user_id, reason)
        VALUES ($1, $2, $3)
        RETURNING id
        `,
        [params.courtId, params.userId, params.reason]
      );
      requestId = inserted.rows[0].id;
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505') {
        throw new DuplicateDeletionRequestException();
      }
      throw error;
    }

    const recentEmail = await client.query(
      `
      SELECT id
      FROM court_deletion_requests
      WHERE court_id = $1
        AND emailed_at IS NOT NULL
        AND emailed_at > NOW() - INTERVAL '1 day'
      LIMIT 1
      `,
      [params.courtId]
    );
    shouldEmail = recentEmail.rows.length === 0;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  if (!shouldEmail || requestId === null) {
    return;
  }

  try {
    await sendDeletionRequestEmail({
      courtId: params.courtId,
      courtName: params.courtName,
      requesterEmail: params.requesterEmail,
      reason: params.reason
    });
    await pool.query(
      `UPDATE court_deletion_requests SET emailed_at = NOW() WHERE id = $1`,
      [requestId]
    );
  } catch (error) {
    await pool.query(`DELETE FROM court_deletion_requests WHERE id = $1`, [requestId]);
    throw error;
  }
}
