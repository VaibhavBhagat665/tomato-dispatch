export const redisKeys = {
  geoRiders: 'geo:riders',
  seenRiders: 'seen:riders',
  riderLoc: (riderId: string) => `rider:${riderId}:loc`,
  riderActive: (riderId: string) => `rider:${riderId}:active`,
  pingsBuf: 'pings:buf',
  trackChannel: (orderId: string) => `track-${orderId}`,
  reaperLock: 'reaper:lock',
  eta: (orderId: string) => `eta:${orderId}`,
  surgeCells: 'surge:cells',
};
