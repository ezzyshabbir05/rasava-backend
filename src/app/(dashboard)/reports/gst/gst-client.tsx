'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { HugeiconsIcon } from '@hugeicons/react';
import { Download01Icon } from '@hugeicons/core-free-icons';
import {
  buildCsvDocument,
  computeGstSupplySummary,
  computeHsnSummary,
  computeTable13Summary,
  type GstInvoiceInput,
} from '@/lib/gst-report-helpers';
import { formatINR } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const minorToRs = (m: number) => (m / 100).toFixed(2);

export function GstReportsClient({
  from,
  to,
  rows,
  isTruncated = false,
}: {
  from: string;
  to: string;
  rows: GstInvoiceInput[];
  isTruncated?: boolean;
}) {
  const router = useRouter();
  const [fromDate, setFromDate] = useState(from);
  const [toDate, setToDate] = useState(to);

  const table13 = useMemo(() => computeTable13Summary(rows), [rows]);
  const summary = useMemo(() => computeGstSupplySummary(rows), [rows]);
  const hsnRows = useMemo(() => computeHsnSummary(rows), [rows]);
  const creditNoteRows = useMemo(
    () => rows.filter((r) => r.invoiceType === 'CREDIT_NOTE' && r.status !== 'CANCELLED'),
    [rows],
  );
  const activeInvoices = useMemo(
    () => rows.filter((r) => r.invoiceType !== 'CREDIT_NOTE' && r.status !== 'CANCELLED'),
    [rows],
  );

  function applyDates(e: React.FormEvent) {
    e.preventDefault();
    router.push(`/reports/gst?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`);
  }

  return (
    <div className="space-y-6">
      <form onSubmit={applyDates} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="gst-from">From (IST)</Label>
          <Input
            id="gst-from"
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-44"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gst-to">To (IST)</Label>
          <Input
            id="gst-to"
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-44"
          />
        </div>
        <Button type="submit" variant="secondary">
          Apply Range
        </Button>
      </form>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardHeader>
            <CardDescription>B2B Outward Supplies ({summary.b2b.count})</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatINR(summary.b2b.grandTotalMinor)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>B2C Outward Supplies ({summary.b2c.count})</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatINR(summary.b2c.grandTotalMinor)}
            </CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Credit Notes ({summary.creditNotes.count})</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatINR(summary.creditNotes.grandTotalMinor)}
            </CardTitle>
          </CardHeader>
        </Card>
      </div>

      {isTruncated && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-2.5 text-sm text-foreground">
          Showing the latest 5,000 invoices in this range. Narrow the date filter before filing GSTR-1 so totals are complete.
        </div>
      )}

      <Tabs defaultValue="table13" className="space-y-4">
        <TabsList>
          <TabsTrigger value="table13">Table 13 (Documents)</TabsTrigger>
          <TabsTrigger value="supplies">B2B &amp; B2C</TabsTrigger>
          <TabsTrigger value="credit-notes">Credit Notes</TabsTrigger>
          <TabsTrigger value="hsn">HSN / SAC</TabsTrigger>
        </TabsList>

        <TabsContent value="table13">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div>
                <CardTitle>Documents Issued (GSTR-1 Table 13)</CardTitle>
                <CardDescription>
                  Includes cancelled invoice numbers — never reuse a cancelled serial.
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    `gstr1-table13-${from}-${to}.csv`,
                    buildCsvDocument(
                      ['Nature of Document', 'Series', 'Sr. No. From', 'Sr. No. To', 'Total Number', 'Cancelled', 'Net Issued'],
                      table13.map((r) => [
                        r.nature,
                        r.series,
                        r.fromSerial,
                        r.toSerial,
                        r.totalIssued,
                        r.cancelled,
                        r.netIssued,
                      ]),
                    ),
                  )
                }
              >
                <HugeiconsIcon icon={Download01Icon} className="size-4" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[210px]">Nature</TableHead>
                    <TableHead className="w-[140px]">Series</TableHead>
                    <TableHead className="w-[150px]">From Serial</TableHead>
                    <TableHead className="w-[150px]">To Serial</TableHead>
                    <TableHead className="w-[90px] text-center">Total</TableHead>
                    <TableHead className="w-[100px] text-center">Cancelled</TableHead>
                    <TableHead className="w-[90px] text-center">Net</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {table13.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                        No documents issued in this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    table13.map((r) => (
                      <TableRow key={`${r.nature}-${r.series}`}>
                        <TableCell className="truncate" title={r.nature}>{r.nature}</TableCell>
                        <TableCell className="truncate font-mono text-xs" title={r.series}>{r.series}</TableCell>
                        <TableCell className="truncate font-mono text-xs" title={r.fromSerial}>{r.fromSerial}</TableCell>
                        <TableCell className="truncate font-mono text-xs" title={r.toSerial}>{r.toSerial}</TableCell>
                        <TableCell className="text-center tabular-nums">{r.totalIssued}</TableCell>
                        <TableCell className="text-center tabular-nums">{r.cancelled}</TableCell>
                        <TableCell className="text-center font-medium tabular-nums">{r.netIssued}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="supplies">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div>
                <CardTitle>B2B &amp; B2C Invoice Register</CardTitle>
                <CardDescription>Active non-cancelled invoices in the selected range.</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    `gstr1-supplies-${from}-${to}.csv`,
                    buildCsvDocument(
                      ['Invoice Number', 'Date', 'Type', 'Supply', 'Buyer GSTIN', 'Taxable', 'Tax', 'Total'],
                      activeInvoices.map((inv) => [
                        inv.invoiceNumber,
                        inv.createdAt,
                        inv.invoiceType,
                        inv.supplyType,
                        inv.buyerGstin ?? '',
                        minorToRs(Math.max(0, inv.grandTotalMinor - inv.taxMinor - inv.roundOffMinor)),
                        minorToRs(inv.taxMinor),
                        minorToRs(inv.grandTotalMinor),
                      ]),
                    ),
                  )
                }
              >
                <HugeiconsIcon icon={Download01Icon} className="size-4" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[160px]">Invoice No.</TableHead>
                    <TableHead className="w-[110px] text-center">Supply</TableHead>
                    <TableHead className="w-[180px]">Buyer GSTIN</TableHead>
                    <TableHead className="w-[120px] text-right">Taxable</TableHead>
                    <TableHead className="w-[110px] text-right">Tax</TableHead>
                    <TableHead className="w-[120px] text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeInvoices.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        No active invoices in this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    activeInvoices.slice(0, 200).map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell className="truncate font-mono text-xs" title={inv.invoiceNumber}>
                          {inv.invoiceNumber}
                        </TableCell>
                        <TableCell className="text-center text-xs">{inv.supplyType}</TableCell>
                        <TableCell className="truncate font-mono text-xs" title={inv.buyerGstin ?? ''}>
                          {inv.buyerGstin || '—'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatINR(Math.max(0, inv.grandTotalMinor - inv.taxMinor - inv.roundOffMinor))}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatINR(inv.taxMinor)}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatINR(inv.grandTotalMinor)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="credit-notes">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div>
                <CardTitle>Credit Notes (Section 34)</CardTitle>
                <CardDescription>
                  Tax credit notes reverse GST; non-tax adjustments show ₹0.00 GST reversed.
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    `gstr1-credit-notes-${from}-${to}.csv`,
                    buildCsvDocument(
                      ['Credit Note No.', 'Date', 'Supply', 'Buyer GSTIN', 'Taxable', 'GST Reversed', 'Total'],
                      creditNoteRows.map((cn) => [
                        cn.invoiceNumber,
                        cn.createdAt,
                        cn.supplyType,
                        cn.buyerGstin ?? '',
                        minorToRs(Math.max(0, cn.grandTotalMinor - cn.taxMinor)),
                        minorToRs(cn.taxMinor),
                        minorToRs(cn.grandTotalMinor),
                      ]),
                    ),
                  )
                }
              >
                <HugeiconsIcon icon={Download01Icon} className="size-4" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[170px]">Credit Note No.</TableHead>
                    <TableHead className="w-[120px] text-center">Kind</TableHead>
                    <TableHead className="w-[130px] text-right">Taxable</TableHead>
                    <TableHead className="w-[130px] text-right">GST Reversed</TableHead>
                    <TableHead className="w-[130px] text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {creditNoteRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                        No credit notes issued in this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    creditNoteRows.map((cn) => (
                      <TableRow key={cn.id}>
                        <TableCell className="truncate font-mono text-xs" title={cn.invoiceNumber}>
                          {cn.invoiceNumber}
                        </TableCell>
                        <TableCell className="text-center text-xs">
                          {cn.taxMinor > 0 ? 'Tax CN' : 'Non-tax Adj.'}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatINR(Math.max(0, cn.grandTotalMinor - cn.taxMinor))}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatINR(cn.taxMinor)}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatINR(cn.grandTotalMinor)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hsn">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div>
                <CardTitle>HSN / SAC Summary</CardTitle>
                <CardDescription>Aggregated from snapshotted invoice line items.</CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  downloadCsv(
                    `gstr1-hsn-${from}-${to}.csv`,
                    buildCsvDocument(
                      ['HSN/SAC', 'GST Rate (%)', 'Quantity', 'Taxable Value', 'Estimated Tax', 'Total Value'],
                      hsnRows.map((h) => [
                        h.hsnCode,
                        (h.rateBps / 100).toFixed(2),
                        (h.qtyThousandths / 1000).toFixed(2),
                        minorToRs(h.taxableMinor),
                        minorToRs(h.taxMinor),
                        minorToRs(h.totalMinor),
                      ]),
                    ),
                  )
                }
              >
                <HugeiconsIcon icon={Download01Icon} className="size-4" />
                Export CSV
              </Button>
            </CardHeader>
            <CardContent>
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[180px]">HSN / SAC</TableHead>
                    <TableHead className="w-[110px] text-center">Rate</TableHead>
                    <TableHead className="w-[100px] text-right">Qty</TableHead>
                    <TableHead className="w-[130px] text-right">Taxable</TableHead>
                    <TableHead className="w-[130px] text-right">Tax</TableHead>
                    <TableHead className="w-[130px] text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {hsnRows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        No HSN/SAC line data in this period.
                      </TableCell>
                    </TableRow>
                  ) : (
                    hsnRows.map((h) => (
                      <TableRow key={`${h.hsnCode}-${h.rateBps}`}>
                        <TableCell className="truncate font-mono text-xs" title={h.hsnCode}>
                          {h.hsnCode}
                        </TableCell>
                        <TableCell className="text-center tabular-nums">
                          {(h.rateBps / 100).toFixed(2)}%
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {(h.qtyThousandths / 1000).toFixed(2)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatINR(h.taxableMinor)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatINR(h.taxMinor)}</TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatINR(h.totalMinor)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
