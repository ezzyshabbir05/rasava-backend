import Link from 'next/link';
import { desc, eq } from 'drizzle-orm';
import { masterStationEvents, outletMasterStations } from '@/db/schema';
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

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const [station] = await tx
      .select({
        stationCode: outletMasterStations.stationCode,
        status: outletMasterStations.status,
        hostname: outletMasterStations.hostname,
        osInfo: outletMasterStations.osInfo,
        appVersion: outletMasterStations.appVersion,
        protocolVersion: outletMasterStations.protocolVersion,
        lastCompatStatus: outletMasterStations.lastCompatStatus,
        lanClientsSnapshot: outletMasterStations.lanClientsSnapshot,
        lastIp: outletMasterStations.lastIp,
        lastSeenAt: outletMasterStations.lastSeenAt,
        pairedAt: outletMasterStations.pairedAt,
      })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, outlet.outletId))
      .limit(1);

    const events = await tx
      .select({
        id: masterStationEvents.id,
        eventType: masterStationEvents.eventType,
        hostname: masterStationEvents.hostname,
        ipAddress: masterStationEvents.ipAddress,
        actorRole: masterStationEvents.actorRole,
        reason: masterStationEvents.reason,
        createdAt: masterStationEvents.createdAt,
      })
      .from(masterStationEvents)
      .where(eq(masterStationEvents.outletId, outlet.outletId))
      .orderBy(desc(masterStationEvents.createdAt))
      .limit(50);

    return { station: station ?? null, events };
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
          <CardTitle>{data.station?.stationCode ?? 'Unassigned'}</CardTitle>
          <CardDescription>
            {data.station?.pairedAt
              ? `Paired ${formatISTDateTime(data.station.pairedAt)}`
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
                {data.station?.osInfo ?? '—'} · {data.station?.appVersion ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last IP</dt>
              <dd className="font-mono text-xs font-medium">{data.station?.lastIp ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Last Heartbeat</dt>
              <dd className="font-medium">{formatISTDateTime(data.station?.lastSeenAt)}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Connected Node Terminals</CardTitle>
          <CardDescription>
            Secondary Wi-Fi terminals paired with this Host Terminal (token-free summary synced via heartbeat).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Terminal</TableHead>
                <TableHead>Version / Protocol</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last Seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(() => {
                const nodes = Array.isArray(data.station?.lanClientsSnapshot)
                  ? (data.station.lanClientsSnapshot as Array<{
                      id: string;
                      device_name: string;
                      status: string;
                      app_version?: string | null;
                      protocol_version?: number | null;
                      last_compat_status?: string | null;
                      last_seen_at: number;
                    }>)
                  : [];
                if (nodes.length === 0) {
                  return (
                    <TableRow>
                      <TableCell colSpan={4} className="py-6 text-center text-muted-foreground">
                        No Node Terminals reported yet.
                      </TableCell>
                    </TableRow>
                  );
                }
                return nodes.map((n) => (
                  <TableRow key={n.id}>
                    <TableCell className="font-medium">{n.device_name}</TableCell>
                    <TableCell className="text-xs">
                      {n.app_version ?? '—'} · v{n.protocol_version ?? '?'}
                      {n.last_compat_status && n.last_compat_status !== 'COMPATIBLE' ? ` (${n.last_compat_status})` : ''}
                    </TableCell>
                    <TableCell>
                      <Badge variant={n.status === 'ACTIVE' ? 'success' : 'secondary'}>
                        {n.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {n.last_seen_at ? formatISTDateTime(new Date(n.last_seen_at * 1000)) : '—'}
                    </TableCell>
                  </TableRow>
                ));
              })()}
            </TableBody>
          </Table>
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
                    <TableCell className="font-mono text-xs">{ev.eventType}</TableCell>
                    <TableCell>{ev.hostname ?? '—'}</TableCell>
                    <TableCell className="font-mono text-xs">{ev.ipAddress ?? '—'}</TableCell>
                    <TableCell>{ev.reason ?? '—'}</TableCell>
                    <TableCell>{formatISTDateTime(ev.createdAt)}</TableCell>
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
