import { AppError } from '../common/errors.js';
import { toRupees } from '../common/money.js';
import type { RestaurantResponseDto, RestaurantsResponseDto } from '../dtos/restaurant.dto.js';
import type { RestaurantRepository } from '../repositories/restaurant.repository.js';

const MAX_LISTED = 100;

export class RestaurantService {
  private readonly restaurants: RestaurantRepository;

  constructor(restaurants: RestaurantRepository) {
    this.restaurants = restaurants;
  }

  async listRestaurants(): Promise<RestaurantsResponseDto> {
    const listed = await this.restaurants.findWithMenu(MAX_LISTED);
    return { restaurants: listed.map(({ topDishes, ...summary }) => ({ ...summary, top_dishes: topDishes })) };
  }

  async getRestaurant(id: string): Promise<RestaurantResponseDto> {
    const restaurant = await this.restaurants.findById(id);
    if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
    return {
      ...restaurant,
      menu: restaurant.menu.map(({ name, description, isVeg, pricePaise }) => ({
        name,
        description,
        is_veg: isVeg,
        price: toRupees(pricePaise),
      })),
    };
  }
}
