import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await db.execute(sql`SELECT 1`);
    return NextResponse.json({ status: 'ok', service: 'rasava-web' });
  } catch {
    return NextResponse.json(
      { status: 'db_unavailable', service: 'rasava-web' },
      { status: 503 },
    );
  }
}
