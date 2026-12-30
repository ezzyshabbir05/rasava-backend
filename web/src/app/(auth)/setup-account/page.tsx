import { redirect } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { requireWebAccess } from '@/lib/authz';
import { SetupAccountForm } from './setup-form';

export const metadata = {
  title: 'Complete Account Setup',
};

export default async function SetupAccountPage() {
  const ctx = await requireWebAccess({ allowPasswordChangePending: true });
  if (!ctx.mustChangePassword) {
    redirect('/');
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Complete your account setup</CardTitle>
          <CardDescription>
            Set a permanent password for <strong>@{ctx.username}</strong> before accessing Rasava Meridian.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SetupAccountForm defaultName={ctx.fullName} defaultPhone={ctx.phone ?? ''} />
        </CardContent>
      </Card>
    </div>
  );
}
