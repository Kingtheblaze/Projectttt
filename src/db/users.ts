import { eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';

function getConfiguredAdminEmails(): string[] {
  const raw = process.env['ADMIN_EMAIL'] ?? '';
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export async function upsertAuthUser(
  uid: string,
  email: string,
  displayName?: string | null,
) {
  const normalizedEmail = email.trim().toLowerCase();
  const configuredAdmins = getConfiguredAdminEmails();
  const isConfiguredAdmin = configuredAdmins.includes(normalizedEmail);

  try {
    return await db.transaction(async (tx) => {
      // Serialize first-run admin bootstrap check
      await tx.execute(sql`SELECT pg_advisory_xact_lock(78451240)`);

      const [existing] = await tx
        .select()
        .from(users)
        .where(eq(users.uid, uid))
        .limit(1);

      if (existing) {
        const nextRole = isConfiguredAdmin ? 'admin' : existing.role;
        const [updated] = await tx
          .update(users)
          .set({
            email: normalizedEmail,
            displayName: displayName ?? existing.displayName,
            role: nextRole,
          })
          .where(eq(users.uid, uid))
          .returning();
        return updated;
      }

      let role: 'admin' | 'user' = 'user';
      if (isConfiguredAdmin) {
        role = 'admin';
      } else if (configuredAdmins.length === 0) {
        const [existingAdmin] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.role, 'admin'))
          .limit(1);
        if (!existingAdmin) {
          role = 'admin';
        }
      }

      const [created] = await tx
        .insert(users)
        .values({
          uid,
          email: normalizedEmail,
          displayName: displayName ?? null,
          role,
        })
        .returning();

      return created;
    });
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Failed to verify user account.', { cause: error });
  }
}
