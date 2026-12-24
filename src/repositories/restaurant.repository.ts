import type { Pool } from 'pg';
import type { Location } from '../common/geo.js';

export interface MenuItem {
  name: string;
  description: string;
  isVeg: boolean;
  pricePaise: number;
}

export interface RestaurantSummary {
  id: string;
  name: string;
  location: Location;
}

export interface Restaurant extends RestaurantSummary {
  menu: MenuItem[];
}

export interface ListedRestaurant extends RestaurantSummary {
  topDishes: string[];
}

const SUMMARY = `r.id, r.name, json_build_object('lat', r.lat, 'lng', r.lng) AS location`;

export class RestaurantRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async findById(id: string): Promise<Restaurant | null> {
    const { rows } = await this.pool.query<Restaurant>(
      `SELECT ${SUMMARY},
              coalesce((SELECT json_agg(json_build_object(
                          'name', m.name, 'description', m.description,
                          'isVeg', m.is_veg, 'pricePaise', m.price_paise
                        ) ORDER BY m.line_no)
                        FROM menu_items m WHERE m.restaurant_id = r.id), '[]') AS menu
       FROM restaurants r WHERE r.id = $1`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findWithMenu(limit: number): Promise<ListedRestaurant[]> {
    const { rows } = await this.pool.query<ListedRestaurant>(
      `SELECT ${SUMMARY},
              ARRAY(SELECT m.name FROM menu_items m WHERE m.restaurant_id = r.id
                    ORDER BY m.line_no LIMIT 3) AS "topDishes"
       FROM restaurants r
       WHERE EXISTS (SELECT 1 FROM menu_items m WHERE m.restaurant_id = r.id)
       ORDER BY r.name, r.id LIMIT $1`,
      [limit],
    );
    return rows;
  }
}
