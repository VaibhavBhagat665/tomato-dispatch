export const redisKeys = {
  geoRiders: 'geo:riders',           // Geospatial index of active riders
  seenRiders: 'seen:riders',         // Last-seen timestamp tracker
  riderLoc: (riderId: string) => `rider:${riderId}:loc`,
  riderActive: (riderId: string) => `rider:${riderId}:active`,
  pingsBuf: 'pings:buf',
  trackChannel: (orderId: string) => `track-${orderId}`,
  reaperLock: 'reaper:lock',
  eta: (orderId: string) => `eta:${orderId}`,
  surgeCells: 'surge:cells',
};
