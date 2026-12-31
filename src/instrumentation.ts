export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startStationBackgroundServices } = await import('@/lib/station/events');
    startStationBackgroundServices();
  }
}
