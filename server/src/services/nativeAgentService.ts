import { createHash, randomInt } from 'crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import { db } from '../db/db';
import { nativeAgentPairings, type NativeAgentProcessSetting } from '../db/schema';

export type NativeAgentProcess = NativeAgentProcessSetting;

export interface NativeAgentPairing {
  submissionId: string;
  examId: string;
  permittedProcesses: NativeAgentProcess[];
  apiBaseUrl: string;
  expiresAt: Date;
}

const PAIRING_TICKET_TTL_MS = 5 * 60 * 1000;

function hashCode(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

export async function createNativeAgentPairing(
  submissionId: string,
  examId: string,
  permittedProcesses: NativeAgentProcess[],
  apiBaseUrl: string,
): Promise<{ code: string; expiresAt: string }> {
  const now = new Date();
  await db.delete(nativeAgentPairings).where(lt(nativeAgentPairings.expiresAt, now));
  await db.delete(nativeAgentPairings).where(eq(nativeAgentPairings.submissionId, submissionId));

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomInt(10_000_000, 100_000_000).toString();
    const expiresAt = new Date(now.getTime() + PAIRING_TICKET_TTL_MS);
    const [created] = await db
      .insert(nativeAgentPairings)
      .values({
        codeHash: hashCode(code),
        submissionId,
        examId,
        permittedProcesses,
        apiBaseUrl,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning({ codeHash: nativeAgentPairings.codeHash });
    if (created) return { code, expiresAt: expiresAt.toISOString() };
  }

  throw new Error('Could not generate a unique Windows monitoring pairing code.');
}

export async function consumeNativeAgentPairing(code: string): Promise<NativeAgentPairing | null> {
  const [ticket] = await db
    .delete(nativeAgentPairings)
    .where(and(
      eq(nativeAgentPairings.codeHash, hashCode(code)),
      gt(nativeAgentPairings.expiresAt, new Date()),
    ))
    .returning({
      submissionId: nativeAgentPairings.submissionId,
      examId: nativeAgentPairings.examId,
      permittedProcesses: nativeAgentPairings.permittedProcesses,
      apiBaseUrl: nativeAgentPairings.apiBaseUrl,
      expiresAt: nativeAgentPairings.expiresAt,
    });

  return ticket ?? null;
}
