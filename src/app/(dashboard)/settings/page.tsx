import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { authSessions } from '@/db/schema';
import { requireWebAccess } from '@/lib/authz';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { SecurityPanel } from './security-panel';

export const metadata = { title: 'Account & Security' };

export default async function SettingsPage() {
  const ctx = await requireWebAccess();

  const rows = await db
    .select({
      id: authSessions.id,
      ipAddress: authSessions.ipAddress,
      userAgent: authSessions.userAgent,
      createdAt: authSessions.createdAt,
      expiresAt: authSessions.expiresAt,
    })
    .from(authSessions)
    .where(and(eq(authSessions.userId, ctx.userId), gt(authSessions.expiresAt, sql`now()`)))
    .orderBy(desc(sql`(${authSessions.id} = ${ctx.sessionId})`), desc(authSessions.createdAt));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Account & Security"
        description="Manage your universal login credentials and active sessions."
      />

      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Full Name</dt>
              <dd className="font-medium">{ctx.fullName}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Username</dt>
              <dd className="font-mono font-medium">@{ctx.username}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Email</dt>
              <dd className="flex items-center gap-2 font-medium">
                <span className="truncate">{ctx.hasRealEmail ? ctx.email : 'Internal (POS-only)'}</span>
                {!ctx.hasRealEmail && <Badge variant="secondary">Synthetic</Badge>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Active Role</dt>
              <dd className="flex items-center gap-2 font-medium">
                <span>{ctx.activeOutlet.title}</span>
                {ctx.isOwner && <Badge>Immutable Owner</Badge>}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <SecurityPanel
        sessions={rows.map((r) => ({
          id: r.id,
          ipAddress: r.ipAddress,
          userAgent: r.userAgent,
          createdAt: r.createdAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
          isCurrent: r.id === ctx.sessionId,
        }))}
      />
    </div>
  );
}
