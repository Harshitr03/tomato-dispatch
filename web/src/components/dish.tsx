import { dishPicture } from '../lib/pictures';

/** The dish is always named in text beside its picture, so the picture itself is silent. */
export function Dish({ name, eager = false }: { name: string; eager?: boolean }) {
  return <img className="dish" src={dishPicture(name)} alt="" width={640} height={640} loading={eager ? 'eager' : 'lazy'} />;
}

export function Spread({ dishes }: { dishes: string[] }) {
  return (
    <div className="spread" aria-hidden="true">
      {dishes.slice(0, 3).map((name) => (
        <Dish key={name} name={name} eager />
      ))}
    </div>
  );
}
