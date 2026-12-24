import { STAGES, type Status } from '../lib/status';
import { Tomato } from './tomato';

/** Order progress as fruit on a vine, each stage a little riper than the last. */
export function Vine({ status }: { status: Status }) {
  const current = STAGES.findIndex((stage) => stage.status === status);
  return (
    <ol className="vine" aria-label="Order progress">
      {STAGES.map((stage, i) => (
        <li
          key={stage.status}
          data-stage={i}
          data-state={i < current ? 'done' : i === current ? 'now' : 'next'}
          aria-current={i === current ? 'step' : undefined}
        >
          <Tomato />
          <span>{stage.label}</span>
        </li>
      ))}
    </ol>
  );
}
