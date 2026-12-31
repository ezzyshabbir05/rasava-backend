import { requireWebAccess } from '@/lib/authz';
import { pool } from '@/db';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { SecurityPanel } from './security-panel';

export const metadata = { title: 'Account & Security' };

export default async function SettingsPage() {
  const ctx = await requireWebAccess();

  const sessRes = await pool.query<{
    id: string;
    ip_address: string | null;
    user_agent: string | null;
    created_at: Date;
    expires_at: Date;
  }>(
    `SELECT id, ip_address, user_agent, created_at, expires_at
     FROM auth_sessions
     WHERE user_id = $1 AND expires_at > now()
     ORDER BY (id = $2) DESC, created_at DESC`,
    [ctx.userId, ctx.sessionId],
  );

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
        sessions={sessRes.rows.map((r) => ({
          id: r.id,
          ipAddress: r.ip_address,
          userAgent: r.user_agent,
          createdAt: r.created_at.toISOString(),
          expiresAt: r.expires_at.toISOString(),
          isCurrent: r.id === ctx.sessionId,
        }))}
      />
    </div>
  );
}
