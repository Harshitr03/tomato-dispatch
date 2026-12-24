import type { OrderStatus } from './order-status.js';

export interface AnswerFacts {
  status: OrderStatus;
  /** Every status the order has been through, including the current one. */
  reached: readonly OrderStatus[];
  hasRider: boolean;
  late: boolean;
  /** Every number the model was given. */
  numbers: readonly number[];
}

export type UnsupportedClaim = 'EMPTY' | 'STATUS' | 'NUMBER' | 'LATENESS' | 'CAUSE';

const NOT_YET = /\b(?:not|never|no|yet to|waiting|until)\b|n[’']t\b/;
const NOT_CLAIMED = /\b(?:be|being|will|should|once|when|before|after|if)\b/;

const EVENTS: [RegExp, (facts: AnswerFacts) => boolean][] = [
  [/\baccepted\b/, ({ reached }) => reached.includes('ACCEPTED')],
  [/\b(?:ready|packed|cooked)\b/, ({ reached }) => reached.includes('READY')],
  [/\b(?:picked up|collected)\b/, ({ reached }) => reached.includes('PICKED_UP')],
  [/\b(?:delivered|arrived|completed|dropped off)\b/, ({ status }) => status === 'DELIVERED'],
  [/\bcancell?ed\b/, ({ status }) => status === 'CANCELLED'],
  [/\bassigned\b/, ({ hasRider }) => hasRider],
];

const HEADING_TO_RESTAURANT = /\b(?:on (?:its|the|their|his|her) way|heading|en route) to (?:the |your )?(?:restaurant|kitchen|collect|pick)/g;
const ON_THE_ROAD = /\bon (?:its|the|their|his|her) way\b|\bout for delivery\b|\ben route\b|\bbeing delivered\b|\bheading\b/;
const COOKING = /\b(?:being (?:prepared|cooked|made)|preparing|cooking)\b/;
const LATE = /\b(?:late|delayed|behind schedule)\b/;
const ON_TIME = /\b(?:on time|on schedule|on track)\b/;
// Things the tools never report, so any mention is made up.
const UNKNOWN_CAUSES =
  /\b(?:traffic|weather|rain\w*|storm\w*|accident|break ?down|broke down|refund\w*|compensat\w*|voucher|coupon|discount)\b/;

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, 'half an hour': 30, 'an hour': 60,
};
const NUMBERS = new RegExp(`\\d+(?:\\.\\d+)?|\\b(?:${Object.keys(NUMBER_WORDS).reverse().join('|')})\\b`, 'g');

/** Deliberately strict: a good answer wrongly rejected only costs us the template's wording. */
export function findUnsupportedClaim(answer: string, facts: AnswerFacts): UnsupportedClaim | null {
  const text = answer.toLowerCase().replaceAll('_', ' ');
  if (!text.trim()) return 'EMPTY';
  if (UNKNOWN_CAUSES.test(text)) return 'CAUSE';

  for (const [found] of text.matchAll(NUMBERS)) {
    if (!facts.numbers.includes(NUMBER_WORDS[found] ?? Number(found))) return 'NUMBER';
  }
  for (const clause of text.split(/[.!?;:,\n—–]|\b(?:and|but|so)\b/)) {
    if (hasFalseStatus(clause, facts)) return 'STATUS';
    if (LATE.test(clause) && NOT_YET.test(clause) === facts.late) return 'LATENESS';
    if (ON_TIME.test(clause) && facts.late) return 'LATENESS';
  }
  return null;
}

function hasFalseStatus(clause: string, facts: AnswerFacts): boolean {
  for (const [event, happened] of EVENTS) {
    const match = event.exec(clause);
    if (!match) continue;
    const before = clause.slice(0, match.index);
    if (NOT_YET.test(before)) {
      if (happened(facts)) return true;
    } else if (!NOT_CLAIMED.test(before) && !happened(facts)) {
      return true;
    }
  }

  const rest = clause.replace(HEADING_TO_RESTAURANT, '');
  if (rest !== clause && !(facts.hasRider && facts.status === 'READY')) return true;
  if (ON_THE_ROAD.test(rest) && !NOT_YET.test(rest) && facts.status !== 'PICKED_UP') return true;
  return COOKING.test(clause) && !NOT_YET.test(clause) && facts.status !== 'ACCEPTED';
}
