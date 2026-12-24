const files = import.meta.glob<string>('../assets/dishes/*.webp', { eager: true, query: '?url', import: 'default' });

const fileFor = (dish: string) => files[`../assets/dishes/${dish.toLowerCase().replaceAll(' ', '-')}.webp`];

/** A dish nobody has drawn yet gets an empty plate. */
export const dishPicture = (dish: string) => fileFor(dish) ?? fileFor('Plate')!;

const TABLES = ['brick', 'sea', 'saffron', 'leaf'] as const;

/** Each kitchen keeps one table colour on every screen. */
export function tableOf(restaurantId: string) {
  const hash = [...restaurantId].reduce((sum, char) => (Math.imul(sum, 31) + char.charCodeAt(0)) >>> 0, 0);
  return `table-${TABLES[(hash >>> 11) % TABLES.length]}`;
}
