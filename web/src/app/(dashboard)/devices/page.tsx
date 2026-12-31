import Link from 'next/link';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatISTDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { RevokeStationButton } from './revoke-button';

export const metadata = { title: 'Master Station' };

export default async function DevicesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.devices.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const stRes = await client.query<{
      station_code: string;
      status: string;
      hostname: string | null;
      os_info: string | null;
      app_version: string | null;
      last_ip: string | null;
      last_seen_at: Date | null;
      paired_at: Date | null;
    }>(
      `SELECT station_code, status::text AS status, hostname, os_info, app_version, last_ip, last_seen_at, paired_at
       FROM outlet_master_stations WHERE outlet_id = $1`,
      [outlet.outletId],
    );
    const evRes = await client.query<{
      id: string;
      event_type: string;
      hostname: string | null;
      ip_address: string | null;
      actor_role: string | null;
      reason: string | null;
      created_at: Date;
    }>(
      `SELECT id, event_type, hostname, ip_address, actor_role, reason, created_at
       FROM master_station_events
       WHERE outlet_id = $1
       ORDER BY created_at DESC LIMIT 50`,
      [outlet.outletId],
    );
    return { station: stRes.rows[0] ?? null, events: evRes.rows };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Master Station"
        description="Paired billing PC for this outlet."
        actions={
          <Button asChild size="sm">
            <Link href="/link">Pair / Replace PC</Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>{data.station?.station_code ?? 'Unassigned'}</CardTitle>
          <CardDescription>
            {data.station?.paired_at
              ? `Paired ${formatISTDateTime(data.station.paired_at)}`
              : 'Not yet paired'}
          </CardDescription>
          <CardAction>
            <div className="flex items-center gap-2">
              <Badge variant={data.station?.status === 'ACTIVE' ? 'success' : 'secondary'}>
                {data.station?.status ?? 'UNPAIRED'}
              </Badge>
              {data.station?.status === 'ACTIVE' && (
                <RevokeStationButton outletId={outlet.outletId} />
              )}
            </div>
          </CardAction>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">Hostname</dt>
              <dd className="font-medium">{data.station?.hostname ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">OS / App Version</dt>
              <dd className="font-medium">
                {data.station?.os_info ?? '—'} · {data.station?.app_version ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last IP</dt>
              <dd className="font-mono text-xs font-medium">{data.station?.last_ip ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last Heartbeat</dt>
              <dd className="font-medium">{formatISTDateTime(data.station?.last_seen_at)}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Station Audit History</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event</TableHead>
                <TableHead>Hostname</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.events.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    No station events recorded yet.
                  </TableCell>
                </TableRow>
              ) : (
                data.events.map((ev) => (
                  <TableRow key={ev.id}>
                    <TableCell>
                      <Badge variant="outline">{ev.event_type}</Badge>
                    </TableCell>
                    <TableCell>{ev.hostname ?? '—'}</TableCell>
                    <TableCell className="font-mono text-xs">{ev.ip_address ?? '—'}</TableCell>
                    <TableCell>{ev.reason ?? '—'}</TableCell>
                    <TableCell>{formatISTDateTime(ev.created_at)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
