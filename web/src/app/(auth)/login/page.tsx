import Image from 'next/image';
import { LoginForm } from './login-form';

export const metadata = {
  title: 'Sign in',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const params = await searchParams;
  return (
    <div className="relative grid min-h-screen lg:grid-cols-2">
      {/* Left branding panel */}
      <div className="relative hidden overflow-hidden bg-zinc-950 lg:flex lg:flex-col lg:justify-between lg:p-10">
        <Image
          src="/Rasava_Login_Bg.png"
          alt="Rasava atmosphere"
          fill
          priority
          className="object-cover opacity-55"
        />
        <div className="relative z-10 flex items-center gap-3">
          <Image src="/Rasava_Logo_Circle.svg" alt="Rasava" width={36} height={36} />
          <span className="font-serif text-xl font-semibold tracking-tight text-white">
            Rasava Meridian
          </span>
        </div>
        <div className="relative z-10 max-w-md space-y-3 text-white">
          <h2 className="font-serif text-3xl leading-tight font-semibold">
            One account across web control plane and every POS terminal.
          </h2>
          <p className="text-sm text-white/80">
            Manage menus, inventory, GST reporting, team permissions, and terminal pairing from a single server-rendered console.
          </p>
        </div>
      </div>

      {/* Right login form */}
      <div className="flex flex-col items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm space-y-6">
          <div className="space-y-2 text-center lg:text-left">
            <div className="mb-4 flex items-center justify-center gap-2 lg:hidden">
              <Image src="/Rasava_Logo_Circle.svg" alt="Rasava" width={32} height={32} />
              <span className="font-serif text-lg font-semibold">Rasava Meridian</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
            <p className="text-sm text-muted-foreground">
              Sign in with your email address or unique username.
            </p>
          </div>
          <LoginForm nextPath={params.next} initialReason={params.reason} />
        </div>
      </div>
    </div>
  );
}
