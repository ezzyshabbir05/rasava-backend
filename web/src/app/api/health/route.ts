import { NextResponse } from 'next/server';
import { pool } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await pool.query('SELECT 1');
    return NextResponse.json({ status: 'ok', service: 'rasava-web' });
  } catch {
    return NextResponse.json(
      { status: 'db_unavailable', service: 'rasava-web' },
      { status: 503 },
    );
  }
}
