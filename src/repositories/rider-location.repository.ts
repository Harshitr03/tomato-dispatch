import type { Redis } from 'ioredis';
import type { Location } from '../common/geo.js';
import { riderChannel } from '../realtime/order-events.js';

const GEO_KEY = 'riders:geo';
const LAST_SEEN_KEY = 'riders:last_seen';
const OFFLINE_AFTER_MS = 60_000;

// Offline riders go first: otherwise they could fill the COUNT limit and hide riders who are online.
// Removal is batched because Lua's unpack cannot take an unlimited list.
const FIND_NEAREST = `
  local cutoff = ARGV[5]
  while true do
    local silent = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', '(' .. cutoff, 'LIMIT', 0, 1000)
    if #silent == 0 then break end
    redis.call('ZREM', KEYS[1], unpack(silent))
    redis.call('ZREM', KEYS[2], unpack(silent))
  end
  return redis.call('GEOSEARCH', KEYS[1], 'FROMLONLAT', ARGV[1], ARGV[2],
    'BYRADIUS', ARGV[3], 'm', 'ASC', 'COUNT', ARGV[4], 'WITHCOORD', 'WITHDIST')`;

export interface NearbyRider {
  riderId: string;
  distanceMetres: number;
  location: Location;
}

type GeoSearchRow = [id: string, distance: string, position: [lng: string, lat: string]];

export class RiderLocationRepository {
  private readonly redis: Redis;

  constructor(redis: Redis) {
    this.redis = redis;
  }

  async save(riderId: string, { lat, lng }: Location): Promise<void> {
    // Plain commands, because Upstash bills a script and every command inside it. Last seen goes first: a position
    // saved without it would never be cleaned up.
    const results = await this.redis
      .pipeline()
      .zadd(LAST_SEEN_KEY, Date.now(), riderId)
      .geoadd(GEO_KEY, lng, lat, riderId)
      .publish(riderChannel(riderId), JSON.stringify({ lat, lng }))
      .exec();
    throwFirstError(results);
  }

  async findOnline(riderId: string): Promise<Location | null> {
    const results = await this.redis.pipeline().zscore(LAST_SEEN_KEY, riderId).geopos(GEO_KEY, riderId).exec();
    throwFirstError(results);
    const lastSeen = results![0]![1] as string | null;
    const [position] = results![1]![1] as [[lng: string, lat: string] | null];
    if (!position || Number(lastSeen) < Date.now() - OFFLINE_AFTER_MS) return null;
    return { lat: Number(position[1]), lng: Number(position[0]) };
  }

  async findNearestOnline(centre: Location, radiusMetres: number, limit: number): Promise<NearbyRider[]> {
    const rows = (await this.redis.eval(
      FIND_NEAREST,
      2,
      GEO_KEY,
      LAST_SEEN_KEY,
      centre.lng,
      centre.lat,
      radiusMetres,
      limit,
      Date.now() - OFFLINE_AFTER_MS,
    )) as GeoSearchRow[];
    return rows.map(([riderId, distance, [lng, lat]]) => ({
      riderId,
      distanceMetres: Number(distance),
      location: { lat: Number(lat), lng: Number(lng) },
    }));
  }
}

function throwFirstError(results: [error: Error | null, result: unknown][] | null): void {
  for (const [error] of results ?? []) if (error) throw error;
}
