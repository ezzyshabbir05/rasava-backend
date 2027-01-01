'use client';

import { useRouter } from 'next/navigation';
import type { ReportsHubPayload } from '@/lib/analytics-queries';
import type { GstInvoiceInput } from '@/lib/gst-report-helpers';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { GstReportsClient } from '@/app/(dashboard)/reports/gst/gst-client';
import { RevenueReportClient } from './revenue-report-client';
import { TendersReportClient } from './tenders-report-client';
import { ZReportsClient } from './z-reports-client';

export type ReportsHubTab = 'revenue' | 'tenders' | 'z-reports' | 'gst';

export function ReportsHubClient({
  activeTab,
  hubData,
  outletId,
  outletName,
  gstFrom,
  gstTo,
  gstRows,
  gstTruncated,
}: {
  activeTab: ReportsHubTab;
  hubData: ReportsHubPayload;
  outletId: string;
  outletName: string;
  gstFrom: string;
  gstTo: string;
  gstRows: GstInvoiceInput[];
  gstTruncated: boolean;
}) {
  const router = useRouter();

  function onTabChange(next: string) {
    const tab = next as ReportsHubTab;
    const params = new URLSearchParams();
    params.set('tab', tab);
    if (tab === 'gst') {
      params.set('from', gstFrom);
      params.set('to', gstTo);
    }
    router.replace(`/reports?${params.toString()}`, { scroll: false });
  }

  return (
    <Tabs value={activeTab} onValueChange={onTabChange} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="revenue">Revenue</TabsTrigger>
          <TabsTrigger value="tenders">Tenders</TabsTrigger>
          <TabsTrigger value="z-reports">Day-End Z</TabsTrigger>
          <TabsTrigger value="gst">GST / GSTR-1</TabsTrigger>
        </TabsList>
        <p className="text-xs text-muted-foreground">{outletName}</p>
      </div>

      <TabsContent value="revenue" className="mt-0">
        <RevenueReportClient
          monthlyChannels={hubData.monthlyChannels}
          peakHours={hubData.peakHours}
          topDishes={hubData.topDishes}
          categoryRevenue={hubData.categoryRevenue}
          generatedAtIso={hubData.generatedAtIso}
          outletName={outletName}
        />
      </TabsContent>

      <TabsContent value="tenders" className="mt-0">
        <TendersReportClient
          monthlyTenders={hubData.monthlyTenders}
          generatedAtIso={hubData.generatedAtIso}
          outletName={outletName}
        />
      </TabsContent>

      <TabsContent value="z-reports" className="mt-0">
        <ZReportsClient
          zReports={hubData.zReports}
          generatedAtIso={hubData.generatedAtIso}
          outletName={outletName}
        />
      </TabsContent>

      <TabsContent value="gst" className="mt-0">
        <GstReportsClient
          key={`${outletId}:${gstFrom}:${gstTo}`}
          from={gstFrom}
          to={gstTo}
          rows={gstRows}
          isTruncated={gstTruncated}
        />
      </TabsContent>
    </Tabs>
  );
}
