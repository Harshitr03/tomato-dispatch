import { AppError } from '../common/errors.js';
import type { Location } from '../common/geo.js';
import type {
  NearbyRidersDto,
  NearbyRidersResponseDto,
  RiderPingResponseDto,
} from '../dtos/rider.dto.js';
import type { RiderLocationRepository } from '../repositories/rider-location.repository.js';
import type { AuthUser } from './token.service.js';

export class RiderService {
  private readonly locations: RiderLocationRepository;

  constructor(locations: RiderLocationRepository) {
    this.locations = locations;
  }

  async recordPing(user: AuthUser, riderId: string, location: Location): Promise<RiderPingResponseDto> {
    if (user.id !== riderId) {
      throw new AppError(403, 'FORBIDDEN', 'Riders can only report their own location');
    }
    await this.locations.save(riderId, location);
    return { rider_id: riderId, online: true };
  }

  async listNearby(dto: NearbyRidersDto): Promise<NearbyRidersResponseDto> {
    const riders = await this.locations.findNearestOnline(dto, dto.radius_m, dto.limit);
    return {
      riders: riders.map((rider) => ({
        rider_id: rider.riderId,
        distance_m: rider.distanceMetres,
        ...rider.location,
      })),
    };
  }
}
