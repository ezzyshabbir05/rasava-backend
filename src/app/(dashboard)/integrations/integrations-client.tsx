'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type IntegrationCategory = 'all' | 'payments' | 'accounting' | 'communication' | 'developer';

interface IntegrationItem {
  id: string;
  category: Exclude<IntegrationCategory, 'all'>;
  name: string;
  description: string;
  status: 'Available' | 'Coming soon';
  href?: string;
  ctaLabel?: string;
  details: string;
}

const INTEGRATIONS: IntegrationItem[] = [
  {
    id: 'upi-qr',
    category: 'payments',
    name: 'UPI & Dynamic QR',
    description: 'Generate invoice-linked UPI QR codes on printed bills and POS checkout.',
    status: 'Available',
    href: '/billing',
    ctaLabel: 'Open Billing Settings',
    details: 'Configure your UPI VPA and payee name under Billing Settings to print dynamic QR codes on customer receipts.',
  },
  {
    id: 'edc-terminal',
    category: 'payments',
    name: 'Card Terminal (EDC) Bridge',
    description: 'Push bill amounts directly to supported countertop card machines.',
    status: 'Coming soon',
    details: 'Direct USB/LAN push-to-terminal integration is planned for Pine Labs, Paytm, and Razorpay POS devices.',
  },
  {
    id: 'tally-export',
    category: 'accounting',
    name: 'Tally & Zoho Books Export',
    description: 'Export daily GST summaries, sales vouchers, and HSN totals.',
    status: 'Coming soon',
    details: 'Automated voucher and GST summary exports will connect directly to your outlet accounting workflow.',
  },
  {
    id: 'einvoice',
    category: 'accounting',
    name: 'E-Invoicing (IRN)',
    description: 'Generate GST-compliant IRN and signed QR codes for B2B invoices.',
    status: 'Coming soon',
    details: 'GSP integration for automated B2B invoice registration without altering POS billing flow.',
  },
  {
    id: 'whatsapp-receipts',
    category: 'communication',
    name: 'WhatsApp Business Receipts',
    description: 'Send digital GST bills and payment links directly to guests.',
    status: 'Coming soon',
    details: 'Connect your WhatsApp Business API sender ID to share paperless receipts after settlement.',
  },
  {
    id: 'sms-alerts',
    category: 'communication',
    name: 'SMS Order & Waitlist Alerts',
    description: 'Notify guests when tables are ready or takeaway orders are packed.',
    status: 'Coming soon',
    details: 'DLT-compliant SMS template routing for waitlist and order-ready notifications.',
  },
  {
    id: 'webhooks',
    category: 'developer',
    name: 'Outbound Webhooks & API',
    description: 'Subscribe external apps to order, bill, inventory, and catalog events.',
    status: 'Coming soon',
    details: 'Signed webhook endpoints for custom dashboards, ERP sync, or internal reporting tools.',
  },
  {
    id: 'printers-kds',
    category: 'developer',
    name: 'Thermal Printers & KDS Network',
    description: 'Route kitchen tickets and bills across LAN, USB, and Bluetooth hardware.',
    status: 'Available',
    href: '/devices',
    ctaLabel: 'Manage Master Station',
    details: 'Hardware routing and station health are managed locally on your paired Master Station terminal.',
  },
];

const TABS: Array<{ value: IntegrationCategory; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'payments', label: 'Payments' },
  { value: 'accounting', label: 'Accounting' },
  { value: 'communication', label: 'Messaging' },
  { value: 'developer', label: 'Hardware & API' },
];

export function IntegrationsClient() {
  const [tab, setTab] = useState<IntegrationCategory>('all');
  const [selected, setSelected] = useState<IntegrationItem | null>(null);

  const visible = tab === 'all' ? INTEGRATIONS : INTEGRATIONS.filter((i) => i.category === tab);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        External services stay decoupled from your core menu, order types, and billing rules.
      </p>

      <Tabs value={tab} onValueChange={(v) => setTab(v as IntegrationCategory)} className="gap-4">
        <TabsList>
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value={tab}>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {visible.map((item) => (
              <Card key={item.id} className="flex flex-col">
                <CardHeader>
                  <CardTitle>{item.name}</CardTitle>
                  <CardDescription>{item.description}</CardDescription>
                </CardHeader>
                <CardContent className="flex-1">
                  <p className="text-xs text-muted-foreground">Status: {item.status}</p>
                </CardContent>
                <CardFooter className="border-t pt-4">
                  {item.href ? (
                    <Button asChild variant="outline" size="sm">
                      <Link href={item.href}>{item.ctaLabel ?? 'Configure'}</Link>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSelected(item)}
                    >
                      Learn more
                    </Button>
                  )}
                </CardFooter>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>

      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.name}</DialogTitle>
            <DialogDescription>{selected?.description}</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{selected?.details}</p>
          <DialogFooter>
            <Button type="button" onClick={() => setSelected(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
