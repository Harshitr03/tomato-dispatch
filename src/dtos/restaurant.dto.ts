import { z } from 'zod';

export const restaurantParamsSchema = z.object({ id: z.uuid() });

const restaurantSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  location: z.object({ lat: z.number(), lng: z.number() }),
});

export const restaurantsResponseSchema = z.object({
  restaurants: z.array(restaurantSummarySchema.extend({ top_dishes: z.array(z.string()).describe('The first three on the menu') })),
});

export const restaurantResponseSchema = restaurantSummarySchema.extend({
  menu: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      is_veg: z.boolean(),
      price: z.number().describe('Rupees'),
    }),
  ),
});

export type RestaurantsResponseDto = z.infer<typeof restaurantsResponseSchema>;
export type RestaurantResponseDto = z.infer<typeof restaurantResponseSchema>;
