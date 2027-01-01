'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isForbidden =
    error.name === 'AuthorizationError' ||
    /permission|forbidden|unauthorized|access denied/i.test(error.message);

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{isForbidden ? 'Access Restricted' : 'Something went wrong'}</CardTitle>
          <CardDescription>
            {isForbidden
              ? 'You do not have permission to view this section for the active outlet.'
              : 'An unexpected error occurred while loading this page.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2">
          {!isForbidden && <Button onClick={() => reset()}>Try again</Button>}
          <Button variant={isForbidden ? 'default' : 'outline'} asChild>
            <Link href="/">Back to dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
